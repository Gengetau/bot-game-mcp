/**
 * 晴空都 V2.2 住宅区与住处（1/2）：分批开放、看房、入住、搬家、回家与 30 天空置封存。
 *
 * 关键不变量：
 *  - 总开关 `c.housingEffective = c.housingEnabled && c.capabilityRegistryEnabled`；关着时绝不暴露住宅动作、字段或后台封存任务。
 *  - 公开视图只暴露每片住宅区的已住户数与开放空房数（零住户姓名/房号泄露）；看房（world_query what=homes）匿名住户只计数不显名、不泄露具体房号。
 *  - 外来居民 `go_home` 使用独立 `purpose = 'go_home'`，按正常票价扣费，不复用室友免车费兜底的 `purpose = 'return'`。
 *  - 屋内储物箱与陈设位复用 `items.state = 'space'`；查询与核对时一律显式排除 `venue_auctions` 占用的拍品行。
 *  - 连续 30 天未进城自动封存：`status = 'sealed'`、`home_id = NULL`（释放房源唯一约束）、陈设归箱、原离线停在屋内的 `place_id` 迁至街口、保留持久提示。
 */
import { chronicleFact } from './chronicle.js';
import { invalidateHome } from './home-watch.js';
import type { Row } from '../core/sqlite.js';
import {
  RESIDENTIAL_DISTRICTS,
  area,
  findNonLivableAreaTarget,
  homePlace,
  isHomePlace,
  place,
  planRoute,
  residentialDistrict,
  residentialDistrictByHub,
  type HomeUnitSpec,
  type Place,
  type ResidentialDistrictId,
  type ResidentialDistrictSpec,
} from './catalog.js';
import { formatKongbi } from './currency.js';
import { CityError, cityPrecondition, type CityErrorCode } from './errors.js';
import { addInboxItem } from './inbox.js';
import { HOUSING, ledger, purseOf, wallet } from './ledger.js';
import type { CityResident, CityService } from './service.js';
import { preflightStartTrip, runningTrip, startTrip, tripView, type TripView } from './trips.js';
import { lastTrainSafeDepartToMs } from './visits.js';

export interface ResidenceRow {
  resident_id: string;
  home_id: string | null;
  status: 'active' | 'sealed';
  doorplate_note: string;
  doorplate_anonymous: number;
  notes_open: number;
  move_count: number;
  moved_in_at: number;
  last_moved_at: number | null;
  sealed_at: number | null;
  sealed_home_id: string | null;
  seal_notice_pending: number;
  updated_at: number;
}

export interface DistrictOpenState {
  district: ResidentialDistrictSpec;
  open: boolean;
  highTierOpen: boolean;
  openUnits: readonly HomeUnitSpec[];
  vacantUnits: readonly HomeUnitSpec[];
  occupiedCount: number;
  namedNeighbors: string[];
  anonymousCount: number;
}

export interface HomesQueryDistrictView {
  district_id: ResidentialDistrictId;
  name: string;
  area: string;
  area_name: string;
  hub_place_id: string;
  hub_name: string;
  building_id: string;
  building_name: string;
  street_address: string;
  blurb: string;
  open: boolean;
  high_tier_open: boolean;
  total_units: number;
  open_units: number;
  occupied_count: number;
  open_vacant_count: number;
  walk_minutes_to_station: number;
  station: string;
  nearby_places: Array<{ id: string; name: string; walk_minutes: number }>;
  neighbors: { named: string[]; anonymous_count: number; total: number };
  vacant_homes: Array<{
    home_id: string;
    unit: string;
    doorplate: string;
    floor: number;
    tier: 'low' | 'high';
    window_view: string;
    stairs_minutes: 1 | 2;
    walk_minutes_to_station: number;
  }>;
}

export interface HomesQueryResult {
  enabled: boolean;
  move_fee_yen: number;
  move_cooldown_days: number;
  seal_after_days: number;
  districts: HomesQueryDistrictView[];
}

export interface PublicResidentialDistrictSummary {
  id: ResidentialDistrictId;
  name: string;
  area: string;
  area_name: string;
  hub_place_id: string;
  building_name: string;
  blurb: string;
  open: boolean;
  occupied_count: number;
  open_vacant_count: number;
}

export interface ActiveResidenceView {
  status: 'active';
  home_id: string;
  district_id: ResidentialDistrictId;
  district_name: string;
  hub_place_id: string;
  doorplate: string;
  floor: number;
  window_view: string;
  at_home: boolean;
  homeward_minutes?: number;
  homeward_fare_yen?: number;
  last_train_home_by_ms?: number;
  last_train_home_close_ms?: number;
}

export interface SealedResidenceView {
  status: 'sealed';
  home_id: null;
  sealed_at_ms: number | null;
  sealed_home_id: string | null;
  sealed_doorplate?: string;
  seal_notice_pending: boolean;
  frozen_items_count: number;
  note: string;
}

export type ResidenceView = ActiveResidenceView | SealedResidenceView;

export interface WelcomeHousingSummary {
  has_home: false;
  note: string;
  open_vacant_total: number;
  districts: Array<{
    id: ResidentialDistrictId;
    name: string;
    area: string;
    open_vacant: number;
    blurb: string;
  }>;
}

export interface HousingPreflightIssue {
  code: CityErrorCode;
  reason: string;
  say: string;
  until_ms?: number;
  data?: Record<string, unknown>;
}

const SEAL_CHECK_DEDUPE_KEY = 'housing:seal_check';

// ───────────────────────── 基础读写 ─────────────────────────

/** 仅在 schema >= v10 且住宅表存在时访问 v10 表（兼容旧版本降级回放测试）。 */
export function hasHousingTables(c: CityService): boolean {
  return (
    c.db.userVersion() >= 10 &&
    c.db.scalar("SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('residences', 'home_displays')") === 2
  );
}

export function residenceOf(c: CityService, residentId: string): ResidenceRow | undefined {
  if (!hasHousingTables(c)) return undefined;
  return c.db.get<ResidenceRow & Row>('SELECT * FROM residences WHERE resident_id = ?', residentId);
}

export function activeResidenceOf(c: CityService, residentId: string): (ResidenceRow & { home_id: string }) | undefined {
  const row = residenceOf(c, residentId);
  if (!row || row.status !== 'active' || !row.home_id) return undefined;
  return row as ResidenceRow & { home_id: string };
}

/** 统计这位居民住处储物箱中（含封存冻结中）的物品行数；显式排除未成交茶屋竞拍与陈设位引用行（严格互斥盘点）。 */
export function countHomeBoxItems(c: CityService, residentId: string): number {
  if (!hasHousingTables(c)) return 0;
  return c.db.scalar(
    `SELECT COUNT(*) FROM items i
     WHERE i.owner_id = ? AND i.state = 'space' AND i.quantity > 0
       AND NOT EXISTS (SELECT 1 FROM venue_auctions a WHERE a.item_id = i.item_id AND a.status <> 'settled')
       AND NOT EXISTS (SELECT 1 FROM home_displays d WHERE d.item_id = i.item_id)`,
    residentId,
  );
}

/** 统计这位居民当前陈设位占用的格数。 */
export function countHomeDisplayItems(c: CityService, residentId: string): number {
  if (!hasHousingTables(c)) return 0;
  return c.db.scalar('SELECT COUNT(*) FROM home_displays WHERE resident_id = ?', residentId);
}

// ───────────────────────── 分批开放与看房 ─────────────────────────

interface ActiveOccupantRow extends Row {
  resident_id: string;
  home_id: string;
  doorplate_anonymous: number;
  name: string;
}

function loadActiveOccupants(c: CityService): Map<string, ActiveOccupantRow> {
  if (!hasHousingTables(c)) return new Map();
  const rows = c.db.all<ActiveOccupantRow>(
    `SELECT r.resident_id, r.home_id, r.doorplate_anonymous, res.name
     FROM residences r
     JOIN residents res ON res.resident_id = r.resident_id
     WHERE r.status = 'active' AND r.home_id IS NOT NULL`,
  );
  const byHome = new Map<string, ActiveOccupantRow>();
  for (const row of rows) byHome.set(row.home_id, row);
  return byHome;
}

function computeDistrictState(
  c: CityService,
  d: ResidentialDistrictSpec,
  occupantsByHome: Map<string, ActiveOccupantRow>,
): DistrictOpenState {
  const open = c.housingOpenDistricts.includes(d.id);
  const lowUnits = d.units.filter((u) => u.tier === 'low');
  const highUnits = d.units.filter((u) => u.tier === 'high');
  let lowOccupied = 0;
  let highOccupied = 0;
  const namedNeighbors: string[] = [];
  let anonymousCount = 0;

  for (const u of d.units) {
    const occ = occupantsByHome.get(u.id);
    if (!occ) continue;
    if (u.tier === 'low') lowOccupied += 1;
    else highOccupied += 1;
    if (occ.doorplate_anonymous) anonymousCount += 1;
    else namedNeighbors.push(occ.name);
  }
  namedNeighbors.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));

  const lowRatio = lowUnits.length > 0 ? lowOccupied / lowUnits.length : 0;
  const highTierOpen =
    open &&
    highUnits.length > 0 &&
    (c.housingOpenHighTierDistricts.includes(d.id) ||
      lowRatio >= c.housingAutoExpandThreshold ||
      highOccupied > 0);

  const openUnits = open ? [...lowUnits, ...(highTierOpen ? highUnits : [])] : [];
  const vacantUnits = openUnits.filter((u) => !occupantsByHome.has(u.id));

  return {
    district: d,
    open,
    highTierOpen,
    openUnits,
    vacantUnits,
    occupiedCount: lowOccupied + highOccupied,
    namedNeighbors,
    anonymousCount,
  };
}

export function allDistrictOpenStates(c: CityService): DistrictOpenState[] {
  const occupants = loadActiveOccupants(c);
  return RESIDENTIAL_DISTRICTS.map((d) => computeDistrictState(c, d, occupants));
}

export function districtOpenState(c: CityService, districtId: ResidentialDistrictId): DistrictOpenState | undefined {
  const d = residentialDistrict(districtId);
  if (!d) return undefined;
  return computeDistrictState(c, d, loadActiveOccupants(c));
}

export function isHomeOpenForMove(c: CityService, homeId: string): boolean {
  const hp = homePlace(homeId);
  if (!hp?.homeSpec) return false;
  const st = districtOpenState(c, hp.homeSpec.districtId);
  if (!st || !st.open) return false;
  return hp.homeSpec.tier === 'low' || st.highTierOpen;
}

/** 找出当前开放空房（可选限定某住宅区），用于选项示例生成与预检。 */
export function openVacantHomes(c: CityService, districtId?: ResidentialDistrictId): HomeUnitSpec[] {
  const states = districtId
    ? (() => {
        const s = districtOpenState(c, districtId);
        return s ? [s] : [];
      })()
    : allDistrictOpenStates(c);
  return states.flatMap((s) => s.vacantUnits);
}

/**
 * `world_query what=homes`：在任何位置（含未进城、在路上）都能查。
 * 展示开放空房的楼层、窗景、到站分钟、身边地点，以及同楼住了谁（匿名住户只计数不显名，绝不泄露任何住户的具体房号）。
 */
export function queryHomes(
  c: CityService,
  opts: { district?: string; area?: string } = {},
): HomesQueryResult {
  const states = allDistrictOpenStates(c);
  const districtFilter = opts.district?.trim();
  const areaFilter = opts.area?.trim();

  const districts: HomesQueryDistrictView[] = [];
  for (const s of states) {
    const d = s.district;
    if (
      districtFilter &&
      d.id !== districtFilter &&
      d.name !== districtFilter &&
      d.hubPlaceId !== districtFilter &&
      d.buildingName !== districtFilter
    ) {
      continue;
    }
    if (areaFilter && d.area !== areaFilter && area(d.area)?.name !== areaFilter) {
      continue;
    }
    districts.push({
      district_id: d.id,
      name: d.name,
      area: d.area,
      area_name: area(d.area)?.name ?? d.area,
      hub_place_id: d.hubPlaceId,
      hub_name: d.hubName,
      building_id: d.buildingId,
      building_name: d.buildingName,
      street_address: d.streetAddress,
      blurb: d.blurb,
      open: s.open,
      high_tier_open: s.highTierOpen,
      total_units: d.units.length,
      open_units: s.openUnits.length,
      occupied_count: s.occupiedCount,
      open_vacant_count: s.vacantUnits.length,
      walk_minutes_to_station: d.walkMinutes,
      station: d.station,
      nearby_places: d.nearbyPlaceIds.map((pid) => {
        const p = place(pid);
        const r = planRoute(d.hubPlaceId, pid);
        return {
          id: pid,
          name: p?.name ?? pid,
          walk_minutes: r?.minutes ?? p?.walkMinutes ?? 0,
        };
      }),
      neighbors: {
        named: s.namedNeighbors,
        anonymous_count: s.anonymousCount,
        total: s.occupiedCount,
      },
      vacant_homes: s.vacantUnits.map((u) => ({
        home_id: u.id,
        unit: u.unit,
        doorplate: u.doorplate,
        floor: u.floor,
        tier: u.tier,
        window_view: u.windowView,
        stairs_minutes: u.stairsMinutes,
        walk_minutes_to_station: d.walkMinutes + u.stairsMinutes,
      })),
    });
  }

  return {
    enabled: c.housingEffective,
    move_fee_yen: c.params.housingMoveFeeYen,
    move_cooldown_days: Math.round(c.params.housingMoveCooldownMs / (24 * 3600_000)),
    seal_after_days: Math.round(c.params.housingSealAfterMs / (24 * 3600_000)),
    districts,
  };
}

/** 公开视图住宅区摘要：只暴露每片已住户数和开放空房数，绝不包含住户名或具体房号。 */
export function publicResidentialSummary(c: CityService): PublicResidentialDistrictSummary[] {
  return allDistrictOpenStates(c).map((s) => ({
    id: s.district.id,
    name: s.district.name,
    area: s.district.area,
    area_name: area(s.district.area)?.name ?? s.district.area,
    hub_place_id: s.district.hubPlaceId,
    building_name: s.district.buildingName,
    blurb: s.district.blurb,
    open: s.open,
    occupied_count: s.occupiedCount,
    open_vacant_count: s.vacantUnits.length,
  }));
}

const WELCOME_DISTRICT_SHORT: Record<ResidentialDistrictId, string> = {
  'south-alley': '商业区背后，下楼是书店和喫茶店',
  'terrace-south': '吹得到海风的高层，近露台与面包店',
  sakaue: '坡上安静小路，和栖光馆同街',
  kawabe: '浮光川畔带小院的连排长屋',
};

/** 首次进城欢迎信息里的住处告知段（只告知、不替选，控制体积在预算内）。 */
export function welcomeHousingSummary(c: CityService): WelcomeHousingSummary {
  const states = allDistrictOpenStates(c);
  const openStates = states.filter((s) => s.open);
  const totalVacant = openStates.reduce((n, s) => n + s.vacantUnits.length, 0);
  return {
    has_home: false,
    note: '你还没有住处，可用 world_query(what="homes") 看房，再用 move_in 免费选一间（不选也能照常逛城）。',
    open_vacant_total: totalVacant,
    districts: openStates.map((s) => ({
      id: s.district.id,
      name: `${s.district.name}·${s.district.buildingName}`,
      area: area(s.district.area)?.name ?? s.district.area,
      open_vacant: s.vacantUnits.length,
      blurb: WELCOME_DISTRICT_SHORT[s.district.id] ?? s.district.blurb,
    })),
  };
}

/** 投影给本人视图（含离城只读视图）的住处块。未开启开关、室友、或从未选过房时返回 undefined。 */
export function residenceViewFor(c: CityService, r: CityResident, at: number): ResidenceView | undefined {
  if (!c.housingEffective || r.origin === 'house') return undefined;
  const row = residenceOf(c, r.resident_id);
  if (!row) return undefined;
  if (row.status === 'sealed' || !row.home_id) {
    const oldHp = row.sealed_home_id ? homePlace(row.sealed_home_id) : undefined;
    const frozenCount = countHomeBoxItems(c, r.resident_id);
    const oldAddr = oldHp?.homeSpec ? `（${oldHp.homeSpec.doorplate}）` : '';
    return {
      status: 'sealed',
      home_id: null,
      sealed_at_ms: row.sealed_at,
      sealed_home_id: row.sealed_home_id,
      ...(oldHp?.homeSpec ? { sealed_doorplate: oldHp.homeSpec.doorplate } : {}),
      seal_notice_pending: row.seal_notice_pending === 1,
      frozen_items_count: frozenCount,
      note: `你的旧住处${oldAddr}因连续未进城已封存，屋内物品（${frozenCount} 项）已安全封箱；调用 world_query(what="homes") 看房并用 move_in 免费重选后，箱子会自动跟到新家。`,
    };
  }
  const hp = homePlace(row.home_id);
  const spec = hp?.homeSpec;
  const d = spec ? residentialDistrict(spec.districtId) : undefined;
  const atHome = r.place_id === row.home_id;
  const route = !atHome && r.place_id ? planRoute(r.place_id, row.home_id) : null;
  let lastTrainHomeByMs: number | undefined;
  let lastTrainHomeCloseMs: number | undefined;
  if (!atHome && r.place_id && route && route.legs.some((l) => l.mode === 'train')) {
    const guard = lastTrainSafeDepartToMs(c, r.place_id, row.home_id, at);
    const mod = c.minuteOfDay(at);
    // 夜里（21:00 后 / 跨午夜终电前）或距回自己家末班安全出发点 4 小时内，附带末班车提醒
    if (guard && guard.closeMs > at && (guard.departByMs - at <= 4 * 3600_000 || mod >= 21 * 60 || mod < 60)) {
      lastTrainHomeByMs = guard.departByMs;
      lastTrainHomeCloseMs = guard.closeMs;
    }
  }
  return {
    status: 'active',
    home_id: row.home_id,
    district_id: spec?.districtId ?? 'south-alley',
    district_name: d?.name ?? '',
    hub_place_id: spec?.hubPlaceId ?? '',
    doorplate: spec?.doorplate ?? row.home_id,
    floor: spec?.floor ?? 1,
    window_view: spec?.windowView ?? '',
    at_home: atHome,
    ...(route ? { homeward_minutes: route.minutes, homeward_fare_yen: route.fareYen } : {}),
    ...(lastTrainHomeByMs !== undefined
      ? { last_train_home_by_ms: lastTrainHomeByMs, last_train_home_close_ms: lastTrainHomeCloseMs }
      : {}),
  };
}

// ───────────────────────── 动作预检与执行 ─────────────────────────

/** 宽容解析住处参数：支持 home / home_id，支持完整编号、门牌或「楼名 房号」。 */
export function resolveHomeInput(raw: unknown): Place | undefined {
  if (typeof raw !== 'string') return undefined;
  const q = raw.trim();
  if (!q) return undefined;
  const exact = homePlace(q);
  if (exact) return exact;
  const hits: Place[] = [];
  for (const d of RESIDENTIAL_DISTRICTS) {
    for (const u of d.units) {
      const hp = homePlace(u.id);
      if (!hp) continue;
      if (
        u.doorplate === q ||
        `${u.buildingName} ${u.unit}` === q ||
        `${u.buildingName}${u.unit}` === q
      ) {
        hits.push(hp);
      }
    }
  }
  return hits.length === 1 ? hits[0] : undefined;
}

/** 只读预检 move_in（无参查“此时是否具备入住资格”，带 homeId 查具体房源）。 */
export function preflightMoveIn(
  c: CityService,
  r: CityResident,
  homeInput?: unknown,
): HousingPreflightIssue | null {
  if (r.origin === 'house') {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'house_no_residence',
      say: '小屋室友住在栖光馆，不在城里另选住处。',
    };
  }
  const existing = residenceOf(c, r.resident_id);
  if (existing && existing.status === 'active' && existing.home_id) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'already_has_home',
      say: '你已经有一处住处了；想换住处请到新住宅区街口用 move_home 办理搬家。',
      data: { home_id: existing.home_id },
    };
  }
  if (homeInput === undefined) {
    if (openVacantHomes(c).length === 0) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'no_vacant_homes',
        say: '当前暂时没有开放的空房。',
      };
    }
    return null;
  }
  const hp = resolveHomeInput(homeInput);
  if (!hp?.homeSpec) {
    if (typeof homeInput === 'string') {
      const nonLivable = findNonLivableAreaTarget(homeInput, c.catalogScope(r));
      if (nonLivable) {
        const isTransitable = nonLivable.openness === 'transitable';
        return {
          code: 'PRECONDITION_FAILED',
          reason: 'area_not_open',
          say: isTransitable
            ? `${nonLivable.area.name}这片区目前仅可经过观光，暂未开放住宅入住。`
            : `${nonLivable.area.name}这片区还在建，暂时去不了，也还不能入住。`,
          data: {
            area: nonLivable.area.id,
            area_name: nonLivable.area.name,
            openness: nonLivable.openness,
            fix: '这片区暂未开放住宅入住；请先调用 world_query(what="homes") 查看已开放住宅区的空房。',
          },
        };
      }
    }
    return {
      code: 'NOT_FOUND',
      reason: 'no_such_home',
      say: `找不到住处「${String(homeInput)}」，请先调用 world_query(what="homes") 看房。`,
    };
  }
  if (!isHomeOpenForMove(c, hp.id)) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'home_not_open',
      say: `${hp.homeSpec.doorplate} 所在的住宅区或高区楼层暂未开放，请从当前开放空房中选择。`,
      data: { home_id: hp.id },
    };
  }
  const occ = c.db.get<{ resident_id: string }>(
    "SELECT resident_id FROM residences WHERE status = 'active' AND home_id = ?",
    hp.id,
  );
  if (occ) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'home_occupied',
      say: `${hp.homeSpec.doorplate} 已经有人入住了，请另选一间空房。`,
      data: { home_id: hp.id },
    };
  }
  return null;
}

/** 执行 move_in（首次任意处免费立即入住；封存后重选免费并带回封箱物品）。须在 c.commit 事务内调用。 */
export function executeMoveIn(c: CityService, r: CityResident, homeInput: unknown, at: number) {
  const issue = preflightMoveIn(c, r, homeInput);
  if (issue) throw new CityError(issue.code, issue.say, issue.reason, issue.data);
  const hp = resolveHomeInput(homeInput)!;
  const spec = hp.homeSpec!;
  const existing = residenceOf(c, r.resident_id);
  const restoredFromSeal = existing?.status === 'sealed';

  if (existing) {
    c.db.run(
      `UPDATE residences
       SET home_id = ?, status = 'active', moved_in_at = ?, sealed_at = NULL, sealed_home_id = NULL, seal_notice_pending = 0, updated_at = ?
       WHERE resident_id = ?`,
      hp.id,
      at,
      at,
      r.resident_id,
    );
  } else {
    c.db.run(
      `INSERT INTO residences(
         resident_id, home_id, status, doorplate_note, doorplate_anonymous, notes_open,
         move_count, moved_in_at, last_moved_at, sealed_at, sealed_home_id, seal_notice_pending, updated_at
       ) VALUES (?, ?, 'active', '', 0, 1, 0, ?, NULL, NULL, NULL, 0, ?)`,
      r.resident_id,
      hp.id,
      at,
      at,
    );
  }

  invalidateHome(c, r.resident_id);
  chronicleFact(c, at, 'move_in');
  const carriedItemsCount = countHomeBoxItems(c, r.resident_id);
  refreshSealCheckSchedule(c, at);
  c.emitTo(
    [r.resident_id],
    'moved_in',
    {
      home_id: hp.id,
      doorplate: spec.doorplate,
      district_id: spec.districtId,
      restored_from_seal: restoredFromSeal,
    },
    at,
  );

  return {
    ok: true as const,
    status: 'completed' as const,
    residence: {
      home_id: hp.id,
      doorplate: spec.doorplate,
      district_id: spec.districtId,
      hub_place_id: spec.hubPlaceId,
      floor: spec.floor,
      window_view: spec.windowView,
    },
    paid_yen: 0,
    ...(restoredFromSeal
      ? { restored_from_seal: true as const, carried_items_count: carriedItemsCount }
      : {}),
  };
}

/** 只读预检 move_home（须有活跃住处、站在目标住宅区公开街口当面办、满 7 天冷却、余额够 3,000 空币）。 */
export function preflightMoveHome(
  c: CityService,
  r: CityResident,
  at: number,
  homeInput?: unknown,
): HousingPreflightIssue | null {
  if (r.origin === 'house') {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'house_no_residence',
      say: '小屋室友住在栖光馆，不在城里办理搬家。',
    };
  }
  const existing = residenceOf(c, r.resident_id);
  if (!existing) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'no_residence',
      say: '你还没有住处，首次选房请直接用 move_in（免费、任意处可办）。',
    };
  }
  if (existing.status === 'sealed' || !existing.home_id) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'residence_sealed',
      say: '你的旧住处已封存，请直接用 move_in 免费重新选房（箱子会自动跟到新家），无需付搬家费。',
    };
  }
  if (!r.place_id || r.trip_id) {
    const curTrip = runningTrip(c, r.resident_id);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'in_transit',
      say: '你还在路上，走到新住宅区街口后再办理搬家。',
      ...(curTrip ? { until_ms: curTrip.ends_at } : {}),
    };
  }

  let targetHome: Place | undefined;
  if (homeInput !== undefined) {
    targetHome = resolveHomeInput(homeInput);
    if (!targetHome?.homeSpec) {
      if (typeof homeInput === 'string') {
        const nonLivable = findNonLivableAreaTarget(homeInput, c.catalogScope(r));
        if (nonLivable) {
          const isTransitable = nonLivable.openness === 'transitable';
          return {
            code: 'PRECONDITION_FAILED',
            reason: 'area_not_open',
            say: isTransitable
              ? `${nonLivable.area.name}这片区目前仅可经过观光，暂未开放住宅入住。`
              : `${nonLivable.area.name}这片区还在建，暂时去不了，也还不能入住。`,
            data: {
              area: nonLivable.area.id,
              area_name: nonLivable.area.name,
              openness: nonLivable.openness,
              fix: '这片区暂未开放住宅入住；请先调用 world_query(what="homes") 查看已开放住宅区的空房。',
            },
          };
        }
      }
      return {
        code: 'NOT_FOUND',
        reason: 'no_such_home',
        say: `找不到住处「${String(homeInput)}」，请先调用 world_query(what="homes") 看房。`,
      };
    }
    if (targetHome.id === existing.home_id) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'same_home',
        say: '你现在就住在这间住处，无需搬家。',
        data: { home_id: targetHome.id },
      };
    }
    if (!isHomeOpenForMove(c, targetHome.id)) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'home_not_open',
        say: `${targetHome.homeSpec.doorplate} 暂未开放入住。`,
        data: { home_id: targetHome.id },
      };
    }
    const occ = c.db.get<{ resident_id: string }>(
      "SELECT resident_id FROM residences WHERE status = 'active' AND home_id = ?",
      targetHome.id,
    );
    if (occ) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'home_occupied',
        say: `${targetHome.homeSpec.doorplate} 已经有人住了，请另选一间空房。`,
        data: { home_id: targetHome.id },
      };
    }
    if (r.place_id !== targetHome.homeSpec.hubPlaceId) {
      const hub = place(targetHome.homeSpec.hubPlaceId);
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'not_at_residential_hub',
        say: `搬家须到新住宅区街口当面办理：请先前往 ${hub?.name ?? targetHome.homeSpec.hubPlaceId}（${targetHome.homeSpec.hubPlaceId}）再调用 move_home。`,
        data: { required_hub: targetHome.homeSpec.hubPlaceId },
      };
    }
  } else {
    const hereDistrict = residentialDistrictByHub(r.place_id);
    if (!hereDistrict) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'not_at_residential_hub',
        say: '搬家须先前往目标住宅区的公开街口当面办理。',
      };
    }
    const localVacant = openVacantHomes(c, hereDistrict.id).filter((u) => u.id !== existing.home_id);
    if (localVacant.length === 0) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'no_vacant_homes',
        say: `${hereDistrict.name}当前没有开放空房可搬入。`,
      };
    }
  }

  if (existing.last_moved_at !== null && at - existing.last_moved_at < c.params.housingMoveCooldownMs) {
    const untilMs = existing.last_moved_at + c.params.housingMoveCooldownMs;
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'move_cooldown',
      say: `7 天内只能搬家一次，下次可搬家时刻为 ${c.clock(untilMs)}。`,
      until_ms: untilMs,
      data: { until_ms: untilMs },
    };
  }

  const fee = c.params.housingMoveFeeYen;
  const w = wallet(c, r.resident_id);
  if (w.available < fee) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'insufficient_funds',
      say: `搬家费不够：办理搬家要 ${formatKongbi(fee)}，你手上能动的只有 ${formatKongbi(w.available)}。`,
      data: { fee_yen: fee },
    };
  }
  return null;
}

/** 执行 move_home（扣搬家费进 sys:housing，原因键 move:<resident_id>:<n>，储物箱与陈设随 resident_id 自动跟走）。 */
export function executeMoveHome(c: CityService, r: CityResident, homeInput: unknown, at: number) {
  const issue = preflightMoveHome(c, r, at, homeInput);
  if (issue) throw new CityError(issue.code, issue.say, issue.reason, issue.data);
  const hp = resolveHomeInput(homeInput)!;
  const spec = hp.homeSpec!;
  const existing = activeResidenceOf(c, r.resident_id)!;
  const fromHomeId = existing.home_id;
  const nextMoveCount = existing.move_count + 1;
  const causeKey = `move:${r.resident_id}:${nextMoveCount}`;
  const fee = c.params.housingMoveFeeYen;

  if (fee > 0) {
    ledger(
      c,
      causeKey,
      'housing_move',
      '搬家费',
      [
        [purseOf(r.resident_id), -fee],
        [HOUSING, fee],
      ],
      null,
    );
  }

  c.db.run(
    'UPDATE residences SET home_id = ?, move_count = ?, last_moved_at = ?, updated_at = ? WHERE resident_id = ?',
    hp.id,
    nextMoveCount,
    at,
    at,
    r.resident_id,
  );
  invalidateHome(c, r.resident_id);

  // 储物箱物品（items.state='space'）与陈设位（home_displays）均按 resident_id 归属，换房号时自然原样跟走
  const carriedBoxItems = countHomeBoxItems(c, r.resident_id);
  const carriedDisplayItems = countHomeDisplayItems(c, r.resident_id);

  c.emitTo(
    [r.resident_id],
    'moved_home',
    {
      from_home_id: fromHomeId,
      to_home_id: hp.id,
      doorplate: spec.doorplate,
      paid_yen: fee,
      cause_key: causeKey,
    },
    at,
  );

  return {
    ok: true as const,
    status: 'completed' as const,
    from_home_id: fromHomeId,
    to_home_id: hp.id,
    doorplate: spec.doorplate,
    paid_yen: fee,
    cause_key: causeKey,
    move_count: nextMoveCount,
    next_move_at_ms: at + c.params.housingMoveCooldownMs,
    carried_box_items: carriedBoxItems,
    carried_display_items: carriedDisplayItems,
  };
}

/** 只读预检外来/人类居民 go_home（未选房/已封存时报错引导选房，其余复用 preflightStartTrip(..., 'go_home')）。 */
export function preflightExternalGoHome(
  c: CityService,
  r: CityResident,
  at: number,
): HousingPreflightIssue | null {
  const row = residenceOf(c, r.resident_id);
  if (!row) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'no_residence',
      say: '你还没有选住处：先调用 world_query(what="homes") 看房，再用 move_in 免费入住，之后就能随时 go_home 回自己家。',
    };
  }
  if (row.status === 'sealed' || !row.home_id) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'residence_sealed',
      say: '你的旧住处因连续未进城已封存，物品仍安全封箱：请先用 world_query(what="homes") 看房，再用 move_in 免费重选一间住处。',
    };
  }
  const tripIssue = preflightStartTrip(c, r, row.home_id, at, null, 'go_home');
  if (!tripIssue) return null;
  return {
    code: tripIssue.code,
    reason: tripIssue.reason ?? 'cannot_go_home',
    say: tripIssue.say,
    ...(tripIssue.until_ms !== undefined ? { until_ms: tripIssue.until_ms } : {}),
    ...(tripIssue.data ? { data: tripIssue.data } : {}),
  };
}

/** 执行外来/人类居民 go_home（purpose='go_home'，按正常票价扣费）。须在 c.commit 事务内调用。 */
export function executeExternalGoHome(
  c: CityService,
  r: CityResident,
  at: number,
): { ok: true; status: 'accepted'; trip: TripView } {
  const issue = preflightExternalGoHome(c, r, at);
  if (issue) throw new CityError(issue.code, issue.say, issue.reason, issue.data);
  const res = activeResidenceOf(c, r.resident_id)!;
  const trip = startTrip(c, r, res.home_id, 'go_home', at, null);
  return { ok: true, status: 'accepted', trip: tripView(trip, c, at) };
}

// ───────────────────────── 空置封存作业（home_seal_check） ─────────────────────────

/** 立即检查并封存所有满足「离线 + 无在途行程 + 连续 30 天未进城」条件的活跃住处。须在事务内调用，且仅在 housingEffective=true 时生效。 */
export function runHomeSealCheck(c: CityService, now: number): number {
  if (!c.housingEffective || !hasHousingTables(c)) return 0;
  const threshold = c.params.housingSealAfterMs;
  const candidates = c.db.all<
    {
      resident_id: string;
      home_id: string;
      place_id: string | null;
      last_seen_at: number;
    } & Row
  >(
    `SELECT r.resident_id, r.home_id, res.place_id, res.last_seen_at
     FROM residences r
     JOIN residents res ON res.resident_id = r.resident_id
     WHERE r.status = 'active'
       AND r.home_id IS NOT NULL
       AND res.in_city = 0
       AND res.trip_id IS NULL
       AND (? - res.last_seen_at) >= ?`,
    now,
    threshold,
  );

  let sealed = 0;
  for (const row of candidates) {
    // 1. 陈设位全部归箱（底层 items 保持 state='space' 冻结不动）
    c.db.run('DELETE FROM home_displays WHERE resident_id = ?', row.resident_id);
    // 2. 置为 sealed 并清空 home_id，立即释放房源唯一约束；留待告知标志
    c.db.run(
      `UPDATE residences
       SET status = 'sealed', home_id = NULL, sealed_at = ?, sealed_home_id = ?, seal_notice_pending = 1, updated_at = ?
       WHERE resident_id = ?`,
      now,
      row.home_id,
      now,
      row.resident_id,
    );
    invalidateHome(c, row.resident_id);
    const hp = homePlace(row.home_id);
    const hubPlaceId = hp?.homeSpec?.hubPlaceId ?? c.params.entryPlace;
    // 3. 若离线前停在旧屋里，将离线坐标迁至所属街口，防止之后房源易主或本人回城时误站他人私有住处
    if (row.place_id === row.home_id) {
      c.db.run(
        'UPDATE residents SET place_id = ?, revision = revision + 1 WHERE resident_id = ?',
        hubPlaceId,
        row.resident_id,
      );
    }
    const frozenCount = countHomeBoxItems(c, row.resident_id);
    const doorplateLabel = hp?.homeSpec?.doorplate ?? row.home_id;
    addInboxItem(c, {
      residentId: row.resident_id,
      kind: 'system_notice',
      placeId: hubPlaceId,
      summary: `你的住处（${doorplateLabel}）因长期未进城已封存，屋内物品（${frozenCount} 项）已安全封箱，可随时免费重选新房。`,
      refKind: 'residence',
      refId: row.home_id,
      untrusted: false,
      createdAt: now,
    });
    c.emitTo(
      [row.resident_id],
      'residence_sealed',
      {
        sealed_home_id: row.home_id,
        sealed_at_ms: now,
        frozen_items_count: frozenCount,
      },
      now,
    );
    sealed += 1;
  }

  return sealed;
}

/**
 * 刷新下一次 home_seal_check 定时作业时刻：
 *  - 统一以 housingEffective 为闸门：关闭时不排程也不续排，保留既有住处与陈设；
 *  - 开启后有活跃离线住处时，取默认巡检周期与「最早将满 30 天封存的时刻」中更早者，既低开销又不滞后。
 */
export function refreshSealCheckSchedule(c: CityService, now: number): void {
  if (!c.housingEffective || !hasHousingTables(c)) return;

  const earliest = c.db.get<{ next_seal_at: number | null }>(
    `SELECT MIN(res.last_seen_at + ?) AS next_seal_at
     FROM residences r
     JOIN residents res ON res.resident_id = r.resident_id
     WHERE r.status = 'active' AND res.in_city = 0 AND res.trip_id IS NULL`,
    c.params.housingSealAfterMs,
  )?.next_seal_at;

  const intervalDue = now + c.params.housingSealCheckIntervalMs;
  const dueAt =
    typeof earliest === 'number' && Number.isFinite(earliest)
      ? Math.min(intervalDue, Math.max(now, earliest))
      : intervalDue;
  c.reschedule('home_seal_check', SEAL_CHECK_DEDUPE_KEY, dueAt, {});
}

export function installHousing(c: CityService): void {
  c.jobHandlers.set('home_seal_check', (_payload, _job, now) => {
    // 开关关闭时即使历史上残留了旧排程，也不得封存或续排，保留已有住处与陈设
    if (!c.housingEffective || !hasHousingTables(c)) return;
    runHomeSealCheck(c, now);
    refreshSealCheckSchedule(c, now);
  });
  c.hooks.recover.push((now) => {
    if (!hasHousingTables(c)) return;
    if (!c.housingEffective) {
      // 关开关重启时撤掉历史 pending 封存作业，既不封存也不续排（未开过时无匹配行，零副作用）；既有在途 go_home 行程仍由 trip_leg 正常收尾
      c.cancelJob(SEAL_CHECK_DEDUPE_KEY);
      return;
    }
    runHomeSealCheck(c, now);
    refreshSealCheckSchedule(c, now);
  });
}

// ───────────────────────── 对账检查 ─────────────────────────

/** 挂入 reconcile.ts 的住宅与屋内物品一致性核对。 */
export function checkHousingReconcile(c: CityService, err: (kind: string, detail: Record<string, unknown>) => void): void {
  if (!hasHousingTables(c)) return;
  const badActive = c.db.all<ResidenceRow & Row>("SELECT * FROM residences WHERE status = 'active'");
  for (const r of badActive) {
    if (!r.home_id || !homePlace(r.home_id)) {
      err('residence_invalid_home', { resident_id: r.resident_id, home_id: r.home_id });
    }
    const res = c.resident(r.resident_id);
    if (res?.origin === 'house') {
      err('house_member_has_residence', { resident_id: r.resident_id, home_id: r.home_id });
    }
  }

  const badSealed = c.db.all<ResidenceRow & Row>("SELECT * FROM residences WHERE status = 'sealed' AND home_id IS NOT NULL");
  for (const r of badSealed) {
    err('sealed_residence_has_home', { resident_id: r.resident_id, home_id: r.home_id });
  }

  // 陈设位必须对应活跃住处、归属同一居民、处于 space、严格单件（quantity=1）、无内核来源且不与茶屋竞拍冲突
  const displays = c.db.all<
    {
      resident_id: string;
      slot: number;
      item_id: string;
      res_status: string | null;
      item_owner: string | null;
      item_state: string | null;
      item_qty: number | null;
      item_origin_ref: string | null;
      in_auction: number;
    } & Row
  >(
    `SELECT d.resident_id, d.slot, d.item_id,
            r.status AS res_status,
            i.owner_id AS item_owner,
            i.state AS item_state,
            i.quantity AS item_qty,
            i.origin_ref AS item_origin_ref,
            EXISTS (SELECT 1 FROM venue_auctions a WHERE a.item_id = d.item_id AND a.status <> 'settled') AS in_auction
     FROM home_displays d
     LEFT JOIN residences r ON r.resident_id = d.resident_id
     LEFT JOIN items i ON i.item_id = d.item_id`,
  );
  for (const d of displays) {
    if (
      d.res_status !== 'active' ||
      d.item_owner !== d.resident_id ||
      d.item_state !== 'space' ||
      d.item_qty !== 1 ||
      d.item_origin_ref !== null ||
      d.in_auction
    ) {
      err('home_display_orphan', {
        resident_id: d.resident_id,
        slot: d.slot,
        item_id: d.item_id,
        res_status: d.res_status,
        item_state: d.item_state,
        item_qty: d.item_qty,
        in_auction: Boolean(d.in_auction),
      });
    }
  }

  // 非竞拍的 space 物品必须归属持有住处记录（active 或 sealed）的非室友居民，避免与茶屋拍品或孤儿行混淆
  const orphanSpaceItems = c.db.all<
    {
      item_id: string;
      owner_id: string;
      type: string;
      quantity: number;
      origin: string | null;
      res_status: string | null;
    } & Row
  >(
    `SELECT i.item_id, i.owner_id, i.type, i.quantity, res.origin AS origin, r.status AS res_status
     FROM items i
     LEFT JOIN residents res ON res.resident_id = i.owner_id
     LEFT JOIN residences r ON r.resident_id = i.owner_id
     WHERE i.state = 'space' AND i.quantity > 0
       AND NOT EXISTS (SELECT 1 FROM venue_auctions a WHERE a.item_id = i.item_id AND a.status <> 'settled')
       AND (r.resident_id IS NULL OR res.origin = 'house' OR i.origin_ref IS NOT NULL)`,
  );
  for (const it of orphanSpaceItems) {
    err('home_space_item_orphan', {
      item_id: it.item_id,
      owner_id: it.owner_id,
      type: it.type,
      quantity: it.quantity,
      origin: it.origin,
      res_status: it.res_status,
    });
  }

  // 任何人不得停留在非本人活跃持有的私有住处内
  const residentPlaces = c.db.all<{ resident_id: string; place_id: string } & Row>(
    "SELECT resident_id, place_id FROM residents WHERE place_id IS NOT NULL AND place_id LIKE '%:home:%'",
  );
  for (const rp of residentPlaces) {
    const p = place(rp.place_id);
    if (!isHomePlace(p)) {
      err('resident_invalid_home_place', { resident_id: rp.resident_id, place_id: rp.place_id });
      continue;
    }
    const owned = activeResidenceOf(c, rp.resident_id);
    if (!owned || owned.home_id !== rp.place_id) {
      err('resident_in_unowned_home', { resident_id: rp.resident_id, place_id: rp.place_id });
    }
  }

  // 室友不得存在进行中的 go_home 行程（室友必须走 purpose='return'）
  const badGoHome = c.db.all<{ trip_id: string; resident_id: string } & Row>(
    `SELECT t.trip_id, t.resident_id
     FROM trips t
     JOIN residents r ON r.resident_id = t.resident_id
     WHERE t.purpose = 'go_home' AND r.origin = 'house' AND t.status = 'running'`,
  );
  for (const t of badGoHome) {
    err('house_member_go_home_trip', { trip_id: t.trip_id, resident_id: t.resident_id });
  }
}
