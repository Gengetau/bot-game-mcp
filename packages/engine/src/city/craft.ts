/**
 * 晴空都 V2.5（§4.4 / M2 §3.2、§4.1）：制作（craft）、家里小厨房与每日委托板交付（deliver_order）。
 *
 * 设计要点：
 *  - 制作复用 V2.3 持久活动框架（activities.kind = 'craft' / activity_finish / 在场续租 / 离线完成 / departPlace 中断）；
 *  - 启动制作时即扣减材料并记 item_events(fate='crafted')，中途中断不退材料；室友从家里带出的物品（origin_ref !== null）严禁作材料；
 *  - 家里小厨房通过私有住处的 { kind: 'workbench', recipes: HOME_KITCHEN_RECIPE_IDS } 声明，产出可吃、可送、可交单；
 *  - 委托板按业务日（JST 04:00 切日，与打工同日界）+ 地点 ID 确定性生成收购单，每人独立每日 3 单额度，
 *    报酬从 sys:jobs 按原因键 deliver:<delivery_id> 记账，结果写收件箱并计入室友 Settlement.income_summary。
 */
import { parseJson, type Row } from '../core/sqlite.js';
import {
  activityOrJobName,
  offlineActivityCapForPlace,
  offlineActivityCountAt,
  runningActivity,
  type ActivityPreflightIssue,
  type ActivityRow,
  type ActivityYieldResult,
} from './activities.js';
import {
  findCapability,
  isStageBCraftItem,
  itemName,
  place,
  placesWithCapability,
  type Place,
} from './catalog.js';
import { formatSignedKongbi } from './currency.js';
import { CityError } from './errors.js';
import { activeResidenceOf } from './housing.js';
import { addInboxItem } from './inbox.js';
import { appendHouseInbox } from './takeout.js';
import { jobDayBounds, type SettlementIncomeEntry, type SettlementIncomeItem } from './jobs.js';
import {
  JOBS,
  addPlain,
  heldItems,
  ledger,
  linkVisitLedger,
  purseOf,
  sanitizeItemMeta,
  takeItems,
  wallet,
  type ItemRow,
} from './ledger.js';
import {
  RECIPES_CATALOG,
  dailyCommissionsForDate,
  findRecipeDef,
  recipesAtPlace,
  type CommissionOrderSpec,
  type RecipeDef,
  type RecipeIngredientSpec,
} from './recipe-catalog.js';
import type { CityResident, CityService } from './service.js';
import { nextPlaceOpenMs, placeOpen, runningTrip } from './trips.js';
import { getActiveVenueSeat } from './venue-games.js';
import { effectiveVisitReturnSchedule, type VisitRow } from './visits.js';
import { visitFundingOf } from './wallet-migration.js';

export interface PlaceRecipeSummary {
  id: string;
  name: string;
  minutes: number;
  ingredients: { type: string; name: string; qty: number; min_flyleaf?: number }[];
  output: { type: string; name: string; qty: number; instance: boolean };
}

export interface PlaceCommissionSummary {
  order_code: string;
  title: string;
  item_type: string;
  item_name: string;
  qty: number;
  reward_yen: number;
  featured: boolean;
  delivered_today: number;
  max_per_resident: number;
}

export interface CommissionQuotaSnapshot {
  daily_used: number;
  daily_limit: number;
  business_date: string;
  day_reset_at_ms: number;
}

interface CraftInputMeta {
  minutes?: number;
  source_title?: string;
  source_flyleaf?: unknown[];
}

interface PickedMaterialPlan {
  picks: { itemId: string; type: string; qty: number }[];
  sourceTitle?: string;
  sourceFlyleaf?: unknown[];
}

function flyleafEntriesOf(row: ItemRow): unknown[] {
  if (row.instance !== 1 || !row.meta_json) return [];
  const meta = parseJson<Record<string, unknown>>(row.meta_json, {});
  return Array.isArray(meta.flyleaf) ? meta.flyleaf : [];
}

function titleOf(row: ItemRow): string | undefined {
  if (row.instance !== 1 || !row.meta_json) return undefined;
  const meta = parseJson<Record<string, unknown>>(row.meta_json, {});
  return typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : undefined;
}

/**
 * 校验并规划某条制作配方所需的材料行（纯只读）：
 *  - 优先挑城内来源（origin_ref === null && borrowed_from === null）的物品；
 *  - 带 minFlyleaf 要求时（如 Zine 需要写满 >= 3 条批注的笔记本）仅选达标的 instance=1 物品；
 *  - 若仅因家里带出（origin_ref !== null）或借来（borrowed_from !== null）导致不足，返回精确原因码。
 */
function planRecipeMaterials(
  c: CityService,
  residentId: string,
  ingredients: readonly RecipeIngredientSpec[],
  preferredItemId?: string,
): { ok: true; plan: PickedMaterialPlan } | { ok: false; issue: ActivityPreflightIssue } {
  const held = heldItems(c, residentId);
  const picks: { itemId: string; type: string; qty: number }[] = [];
  const missing: { type: string; name: string; need: number; have: number }[] = [];
  let sourceTitle: string | undefined;
  let sourceFlyleaf: unknown[] | undefined;

  for (const ing of ingredients) {
    const matching = held.filter((i) => i.type === ing.type);
    const eligible = matching.filter((i) => i.origin_ref === null && i.borrowed_from === null);
    const homeCarriedQty = matching
      .filter((i) => i.origin_ref !== null)
      .reduce((sum, i) => sum + i.quantity, 0);
    const borrowedQty = matching
      .filter((i) => i.origin_ref === null && i.borrowed_from !== null)
      .reduce((sum, i) => sum + i.quantity, 0);

    if (ing.minFlyleaf !== undefined) {
      const annotated = eligible.filter((i) => i.instance === 1 && flyleafEntriesOf(i).length >= ing.minFlyleaf!);
      const chosen =
        (preferredItemId ? annotated.find((i) => i.item_id === preferredItemId) : undefined) ?? annotated[0];
      if (!chosen) {
        if (eligible.length > 0) {
          return {
            ok: false,
            issue: {
              code: 'PRECONDITION_FAILED',
              reason: 'not_enough_notes',
              say: `${itemName(ing.type)}需要先通过 read_item 写满至少 ${ing.minFlyleaf} 条扉页批注，才能编印独立观察小刊。`,
              data: { item_type: ing.type, min_flyleaf: ing.minFlyleaf },
            },
          };
        }
        if (homeCarriedQty >= ing.qty) {
          return {
            ok: false,
            issue: {
              code: 'PRECONDITION_FAILED',
              reason: 'carried_from_home',
              say: '从家里带出来的物品不能当作制作材料。',
              data: { item_type: ing.type },
            },
          };
        }
        if (borrowedQty >= ing.qty) {
          return {
            ok: false,
            issue: {
              code: 'PRECONDITION_FAILED',
              reason: 'item_borrowed',
              say: '借来的物品不能当作制作材料。',
              data: { item_type: ing.type },
            },
          };
        }
        missing.push({ type: ing.type, name: itemName(ing.type), need: ing.qty, have: 0 });
        continue;
      }
      picks.push({ itemId: chosen.item_id, type: ing.type, qty: 1 });
      sourceTitle = titleOf(chosen);
      sourceFlyleaf = flyleafEntriesOf(chosen);
      continue;
    }

    const eligibleQty = eligible.reduce((sum, i) => sum + i.quantity, 0);
    if (eligibleQty < ing.qty) {
      if (eligibleQty + homeCarriedQty >= ing.qty) {
        return {
          ok: false,
          issue: {
            code: 'PRECONDITION_FAILED',
            reason: 'carried_from_home',
            say: '从家里带出来的物品不能当作制作材料，请改用城里购得的原料。',
            data: { item_type: ing.type },
          },
        };
      }
      if (eligibleQty + borrowedQty >= ing.qty) {
        return {
          ok: false,
          issue: {
            code: 'PRECONDITION_FAILED',
            reason: 'item_borrowed',
            say: '借来的物品不能当作制作材料。',
            data: { item_type: ing.type },
          },
        };
      }
      missing.push({ type: ing.type, name: itemName(ing.type), need: ing.qty, have: eligibleQty });
      continue;
    }

    let left = ing.qty;
    for (const row of eligible) {
      if (left <= 0) break;
      const take = Math.min(left, row.quantity);
      picks.push({ itemId: row.item_id, type: ing.type, qty: take });
      left -= take;
    }
  }

  if (missing.length > 0) {
    const desc = missing.map((m) => `${m.name}（需 ${m.need}，现有 ${m.have}）`).join('、');
    return {
      ok: false,
      issue: {
        code: 'PRECONDITION_FAILED',
        reason: 'missing_ingredients',
        say: `制作材料不够：缺少 ${desc}。`,
        data: { missing },
      },
    };
  }

  return {
    ok: true,
    plan: {
      picks,
      ...(sourceTitle ? { sourceTitle } : {}),
      ...(sourceFlyleaf ? { sourceFlyleaf } : {}),
    },
  };
}

/** 校验当前地点是否具备可用工位（含私有住处小厨房权限校验）。 */
function checkWorkbenchAtPlace(
  c: CityService,
  who: CityResident,
  p: Place | undefined,
): { ok: true; place: Place; recipes: readonly string[] } | { ok: false; issue: ActivityPreflightIssue } {
  if (
    !p ||
    (p.wave1SkyportPier && !c.wave1SkyportPierEffective) ||
    (p.wave1HiyorizakaBatch2 && !c.wave1HiyorizakaBatch2Effective) ||
    (p.wave1EastFlowerJazz && !c.jobsEffective) ||
    (p.wave1PotteryQuarter && !c.potteryQuarterEffective) ||
    (p.wave1RyokobouGallery && !c.ryokobouGalleryEffective)
  ) {
    return {
      ok: false,
      issue: { code: 'PRECONDITION_FAILED', reason: 'craft_not_available', say: '当前位置没有可用的制作工位。' },
    };
  }
  if (p.homeSpec) {
    if (!c.housingEffective) {
      return {
        ok: false,
        issue: { code: 'PRECONDITION_FAILED', reason: 'craft_not_available', say: '当前未开放住宅区小厨房。' },
      };
    }
    const owned = activeResidenceOf(c, who.resident_id);
    if (!owned || owned.home_id !== p.id) {
      return {
        ok: false,
        issue: { code: 'PRECONDITION_FAILED', reason: 'not_at_home', say: '只能在自己家的小厨房里做料理。' },
      };
    }
  }
  const cap = findCapability(p, 'workbench');
  if (!cap || cap.recipes.length === 0) {
    return {
      ok: false,
      issue: {
        code: 'PRECONDITION_FAILED',
        reason: 'craft_not_available',
        say: `${p.name}没有制作工位。`,
        data: { place: p.id },
      },
    };
  }
  return { ok: true, place: p, recipes: cap.recipes };
}

/**
 * 制作动作（craft）只读 preflight（不变量 1：视图 options/blocked 与执行共用同一段判定，绝不写库）。
 */
export function preflightCraft(
  c: CityService,
  who: CityResident,
  visit: VisitRow | null,
  at: number,
  input?: { recipe?: string; item_id?: string },
): ActivityPreflightIssue | null {
  if (!c.craftEffective) {
    return { code: 'PRECONDITION_FAILED', reason: 'craft_disabled', say: '制作与委托功能暂未开放。' };
  }
  if (who.in_city !== 1) {
    return { code: 'PRECONDITION_FAILED', reason: 'not_in_city', say: '你现在不在城里。' };
  }
  if (!who.place_id || who.trip_id !== null) {
    const trip = runningTrip(c, who.resident_id);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'in_transit',
      say: '你还在路上，到达工坊或家里小厨房后再开始制作。',
      ...(trip ? { until_ms: trip.ends_at } : {}),
    };
  }
  const active = runningActivity(c, who.resident_id);
  if (active) {
    const activeName = activityOrJobName(active.def_id);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'busy',
      say: `你正在「${activeName}」（预计 ${c.clock(active.ends_at)} 结束），先做完或用 stop_activity 提前结束。`,
      until_ms: active.ends_at,
      data: { activity_id: active.activity_id, def_id: active.def_id, ends_at_ms: active.ends_at },
    };
  }
  if (getActiveVenueSeat(c, who.resident_id)) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'already_seated',
      say: '你正坐在牌桌边，先离桌再开始制作。',
    };
  }
  if (visit) {
    const fb = visitFundingOf(c, visit);
    if (fb.funding_mode === 'bridge_house_errand' || fb.payer === 'house') {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'house_errand_craft_forbidden',
        say: '家用买菜差事外出期间不能占用工坊制作，先把采购办完回家。',
      };
    }
  }

  const wb = checkWorkbenchAtPlace(c, who, place(who.place_id, c.publicPlaceFilter(who)));
  if (!wb.ok) return wb.issue;
  const p = wb.place;

  const open = placeOpen(c, p, at);
  if (!open.open) {
    const reason = open.why === 'closed_rain' ? 'place_closed_rain' : 'place_closed';
    const nextOpen = open.why === 'closed_rain' ? undefined : nextPlaceOpenMs(c, p, at);
    return {
      code: 'PRECONDITION_FAILED',
      reason,
      say: open.why === 'closed_rain' ? `下雨了，${p.name}暂时不开放。` : `${p.name}现在不营业。`,
      ...(nextOpen !== undefined ? { until_ms: nextOpen } : {}),
    };
  }

  const offCap = offlineActivityCapForPlace(p);
  if (offCap !== null && who.origin !== 'house' && !c.hasRealtimeWaiter(who.resident_id)) {
    const curOff = offlineActivityCountAt(c, p.id);
    if (curOff >= offCap) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'place_offline_cap',
        say: `${p.name}现在专注制作或活动的人已经很多了，稍后再来吧。`,
        data: { place: p.id, cap: offCap, current: curOff },
      };
    }
  }

  let def: RecipeDef | undefined;
  if (input && input.recipe !== undefined) {
    const rid = input.recipe.trim();
    def = rid ? findRecipeDef(rid) : undefined;
    if (!def || (isStageBCraftItem(def.output.type) && !c.catalogScope(who).includeWave3StageB)) {
      return {
        code: 'BAD_REQUEST',
        reason: 'unknown_recipe',
        say: '不认识这个制作配方。请看当前地点 here.recipes 或 world_query(what="recipes")。',
      };
    }
    if (!wb.recipes.includes(def.id)) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'recipe_not_available',
        say: `在${p.name}不能制作「${def.name}」。`,
        data: { place: p.id, recipe: def.id },
      };
    }
  } else {
    return null;
  }

  // 室友 leave_by_ms 护栏：制作耗时不得超出回程截止时刻
  if (who.origin === 'house' && visit) {
    const sched = effectiveVisitReturnSchedule(c, visit, who.place_id!, at);
    const endsAt = at + def.minutes * 60_000;
    if (sched && endsAt > sched.dueMs) {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'not_enough_time',
        say: `快到回家时间了，来不及做完「${def.name}」（需 ${def.minutes} 分钟）。`,
        until_ms: sched.dueMs,
        data: { required_minutes: def.minutes, ends_at_ms: endsAt, leave_by_ms: sched.dueMs },
      };
    }
  }

  const matPlan = planRecipeMaterials(c, who.resident_id, def.ingredients, input.item_id?.trim() || undefined);
  if (!matPlan.ok) return matPlan.issue;

  return null;
}

/** 发起制作（须在 c.commit() 单事务内执行，且已通过 preflightCraft）。 */
export function executeCraft(
  c: CityService,
  who: CityResident,
  visit: VisitRow | null,
  at: number,
  input: { recipe: string; item_id?: string },
): Record<string, unknown> {
  const placeId = who.place_id!;
  const p = place(placeId)!;
  const def = findRecipeDef(input.recipe.trim());
  if (!def) throw new CityError('BAD_REQUEST', '不认识这个制作配方。', 'unknown_recipe');

  const matRes = planRecipeMaterials(c, who.resident_id, def.ingredients, input.item_id?.trim() || undefined);
  if (!matRes.ok) {
    throw new CityError(matRes.issue.code, matRes.issue.say, matRes.issue.reason, matRes.issue.data);
  }
  const { picks, sourceTitle, sourceFlyleaf } = matRes.plan;

  // 发起制作时即扣减材料并写 item_events(fate='crafted')；中途离场/中断不退材料
  const consumed: { item_id: string; type: string; name: string; qty: number }[] = [];
  for (const pick of picks) {
    takeItems(c, who.resident_id, { itemId: pick.itemId }, pick.qty, visit?.visit_id ?? null, 'crafted', {
      counterparty: `craft:${def.id}`,
    });
    consumed.push({ item_id: pick.itemId, type: pick.type, name: itemName(pick.type), qty: pick.qty });
  }

  const minutes = def.minutes;
  const endsAt = at + minutes * 60_000;
  const activityId = c.id('act');

  c.db.run('UPDATE activities SET notice_pending = 0 WHERE resident_id = ? AND notice_pending = 1', who.resident_id);

  const inputPayload: CraftInputMeta = {
    minutes,
    ...(sourceTitle ? { source_title: sourceTitle } : {}),
    ...(sourceFlyleaf && sourceFlyleaf.length > 0 ? { source_flyleaf: sourceFlyleaf } : {}),
  };
  c.db.run(
    `INSERT INTO activities(
       activity_id, resident_id, place_id, kind, def_id, visit_id,
       started_at, ends_at, finished_at, status, input_json, result_json, notice_pending
     ) VALUES (?,?,?,?,?,?,?,?,NULL,'running',?,NULL,0)`,
    activityId,
    who.resident_id,
    placeId,
    'craft',
    def.id,
    visit?.visit_id ?? null,
    at,
    endsAt,
    JSON.stringify(inputPayload),
  );

  // 延长外部/人类居民在场租约到 ends_at，确保离线制作照常完成不被 presence_expire 打断
  if (who.origin !== 'house') {
    const fresh = c.mustResident(who.resident_id);
    const leaseUntil = Math.max(fresh.present_until, endsAt, at + c.params.presenceLeaseMs);
    c.db.run(
      'UPDATE residents SET present_until = ?, last_seen_at = ? WHERE resident_id = ?',
      leaseUntil,
      at,
      who.resident_id,
    );
    c.reschedule('presence_expire', `pres:${who.resident_id}`, leaseUntil, { residentId: who.resident_id });
  }

  c.schedule('activity_finish', `act:${activityId}`, endsAt, { activityId });

  c.emitTo(
    [who.resident_id],
    'activity_started',
    {
      activity_id: activityId,
      kind: 'craft',
      def_id: def.id,
      recipe: def.id,
      name: def.name,
      place: placeId,
      place_name: p.name,
      minutes,
      consumed,
      output: { type: def.output.type, name: itemName(def.output.type), qty: def.output.qty },
      started_at_ms: at,
      ends_at_ms: endsAt,
    },
    at,
  );

  return {
    status: 'accepted',
    activity_id: activityId,
    kind: 'craft',
    def_id: def.id,
    recipe: def.id,
    name: def.name,
    place: placeId,
    minutes,
    consumed,
    output: { type: def.output.type, name: itemName(def.output.type), qty: def.output.qty },
    started_at_ms: at,
    ends_at_ms: endsAt,
  };
}

/**
 * 制作完成时发放成品（供 activities.ts#settleActivityFinish 调用，须在单事务内执行）：
 *  - instance=false：并入随身堆叠并记 item_events(fate='crafted')；
 *  - instance=true：逐件生成具名实例（含作者署名、制作地与 Zine 原笔记摘录），记 item_events(fate='crafted')。
 */
export function grantCraftOutputs(
  c: CityService,
  row: ActivityRow,
  who: CityResident,
  def: RecipeDef,
  p: Place,
  evalAt: number,
): ActivityYieldResult[] {
  const out = def.output;
  if (!out.instance) {
    const itemId = addPlain(c, who.resident_id, out.type, out.qty, row.visit_id, 'crafted', `craft:${def.id}`);
    return [{ item_id: itemId, type: out.type, name: itemName(out.type), qty: out.qty }];
  }

  const parsed = parseJson<CraftInputMeta>(row.input_json, {});
  const results: ActivityYieldResult[] = [];
  for (let i = 0; i < out.qty; i++) {
    const itemId = c.id('it');
    const defaultTitle =
      out.type === 'indie_zine'
        ? parsed.source_title || `${who.name}的独立观察小刊`
        : `${who.name}的${itemName(out.type)}`;
    const meta = sanitizeItemMeta({
      title: defaultTitle,
      author_id: who.resident_id,
      author_name: who.name,
      created_at_ms: evalAt,
      location_ref: p.homeSpec ? '家里小厨房' : p.name,
      readonly: true,
      ...(Array.isArray(parsed.source_flyleaf) && parsed.source_flyleaf.length > 0
        ? { flyleaf: parsed.source_flyleaf }
        : {}),
      untrusted: true,
    });
    const originJson = JSON.stringify({
      domain: 'city_craft',
      recipe_id: def.id,
      place_id: p.id,
      activity_id: row.activity_id,
    });
    c.db.run(
      `INSERT INTO items(
         item_id, owner_id, type, quantity, instance, origin_ref, origin_json, meta_json,
         borrowed_from, visit_id, state, shelf_place_id, shelf_price_yen, created_at, updated_at
       ) VALUES (?,?,?,1,1,NULL,?,?,NULL,?,'held',NULL,NULL,?,?)`,
      itemId,
      who.resident_id,
      out.type,
      originJson,
      meta ? JSON.stringify(meta) : null,
      row.visit_id,
      evalAt,
      evalAt,
    );
    c.db.run(
      `INSERT INTO item_events(visit_id, resident_id, item_id, type, origin_ref, quantity, fate, effect_id, counterparty, at)
       VALUES (?,?,?,?,NULL,1,'crafted',NULL,?,?)`,
      row.visit_id,
      who.resident_id,
      itemId,
      out.type,
      `craft:${def.id}`,
      evalAt,
    );
    results.push({ item_id: itemId, type: out.type, name: itemName(out.type), qty: 1 });
  }
  return results;
}

/** 投影某地点的紧凑配方卡片（给 sceneView.here.recipes 守护 4.5KB 预算；完整原料与说明见 world_query what="recipes"）。 */
export function projectPlaceRecipesCompact(
  p: Place | undefined,
): Array<{ id: string; name: string; minutes: number; output_name: string; output_qty: number }> {
  return recipesAtPlace(p).map((def) => ({
    id: def.id,
    name: def.name,
    minutes: def.minutes,
    output_name: itemName(def.output.type),
    output_qty: def.output.qty,
  }));
}

/** 投影某地点的完整制作配方摘要（供 world_query what="recipes" 使用）。 */
export function projectPlaceRecipes(p: Place | undefined): PlaceRecipeSummary[] {
  return recipesAtPlace(p).map((def) => ({
    id: def.id,
    name: def.name,
    minutes: def.minutes,
    ingredients: def.ingredients.map((ing) => ({
      type: ing.type,
      name: itemName(ing.type),
      qty: ing.qty,
      ...(ing.minFlyleaf !== undefined ? { min_flyleaf: ing.minFlyleaf } : {}),
    })),
    output: {
      type: def.output.type,
      name: itemName(def.output.type),
      qty: def.output.qty,
      instance: def.output.instance,
    },
  }));
}

/** world_query what="recipes"：列出全部制作配方及对应工坊地点。 */
export function queryRecipes(c: CityService, areaFilter?: string, viewer?: Pick<CityResident, 'origin'>): {
  recipes: Array<
    PlaceRecipeSummary & {
      category: RecipeDef['category'];
      blurb: string;
      ref_price_yen: number;
      places: { id: string; name: string; area: string }[];
      home_kitchen: boolean;
    }
  >;
} {
  const filter = c.publicPlaceFilter(viewer);
  const wbPlaces = placesWithCapability('workbench', filter);
  const byRecipe = new Map<string, { id: string; name: string; area: string }[]>();
  for (const { place: p, capability } of wbPlaces) {
    if (p.homeSpec) continue;
    if (areaFilter && p.area !== areaFilter) continue;
    for (const rid of capability.recipes) {
      const list = byRecipe.get(rid) ?? [];
      list.push({ id: p.id, name: p.name, area: p.area });
      byRecipe.set(rid, list);
    }
  }
  const recipes = RECIPES_CATALOG.filter((def) =>
    byRecipe.has(def.id) || (!areaFilter && !isStageBCraftItem(def.output.type)) ||
    (def.category === 'kitchen' && c.housingEffective),
  ).map((def) => ({
    id: def.id,
    name: def.name,
    category: def.category,
    minutes: def.minutes,
    ingredients: def.ingredients.map((ing) => ({
      type: ing.type,
      name: itemName(ing.type),
      qty: ing.qty,
      ...(ing.minFlyleaf !== undefined ? { min_flyleaf: ing.minFlyleaf } : {}),
    })),
    output: {
      type: def.output.type,
      name: itemName(def.output.type),
      qty: def.output.qty,
      instance: def.output.instance,
    },
    ref_price_yen: def.unitRefPriceYen,
    blurb: def.blurb,
    places: byRecipe.get(def.id) ?? [],
    home_kitchen: def.category === 'kitchen' && c.housingEffective,
  }));
  return { recipes };
}

// ───────────────────────── 委托板（commission_board / deliver_order） ─────────────────────────

/** 查居民在当前业务日（JST 04:00 切日）的委托交单配额快照。 */
export function commissionQuotaSnapshot(c: CityService, residentId: string, at: number): CommissionQuotaSnapshot {
  const bounds = jobDayBounds(c, at);
  const dailyLimit = c.params.commissionDailyLimit;
  if (!c.economyV25SchemaReady) {
    return {
      daily_used: 0,
      daily_limit: dailyLimit,
      business_date: bounds.businessDate,
      day_reset_at_ms: bounds.endMs,
    };
  }
  const dailyUsed = c.db.scalar(
    'SELECT COUNT(*) FROM commission_deliveries WHERE resident_id = ? AND business_date = ?',
    residentId,
    bounds.businessDate,
  );
  return {
    daily_used: dailyUsed,
    daily_limit: dailyLimit,
    business_date: bounds.businessDate,
    day_reset_at_ms: bounds.endMs,
  };
}

/** 幂等落盘某委托板地点当日的确定性收购单（写入 commission_orders 表，仅在写路径调用）。 */
export function ensureDailyCommissionOrders(
  c: CityService,
  placeId: string,
  at: number,
): Map<string, { orderId: string; spec: CommissionOrderSpec }> {
  const bounds = jobDayBounds(c, at);
  const specs = dailyCommissionsForDate(bounds.businessDate, placeId);
  const map = new Map<string, { orderId: string; spec: CommissionOrderSpec }>();
  for (const spec of specs) {
    const existing = c.db.get<{ order_id: string }>(
      'SELECT order_id FROM commission_orders WHERE business_date = ? AND place_id = ? AND order_code = ?',
      spec.businessDate,
      placeId,
      spec.orderCode,
    );
    if (existing) {
      map.set(spec.orderCode, { orderId: existing.order_id, spec });
    } else {
      const orderId = c.id('com');
      c.db.run(
        `INSERT OR IGNORE INTO commission_orders(
           order_id, business_date, place_id, order_code, item_type, qty, reward_yen, max_per_resident, created_at
         ) VALUES (?,?,?,?,?,?,?,?,?)`,
        orderId,
        spec.businessDate,
        placeId,
        spec.orderCode,
        spec.itemType,
        spec.qty,
        spec.rewardYen,
        spec.maxPerResident,
        at,
      );
      const row = c.db.get<{ order_id: string }>(
        'SELECT order_id FROM commission_orders WHERE business_date = ? AND place_id = ? AND order_code = ?',
        spec.businessDate,
        placeId,
        spec.orderCode,
      )!;
      map.set(spec.orderCode, { orderId: row.order_id, spec });
    }
  }
  return map;
}

/** 只读投影某委托板地点当日收购单（绝不写库，附带居民今日已交次数）。 */
export function projectPlaceCommissions(
  c: CityService,
  placeId: string,
  residentId: string | undefined,
  at: number,
): PlaceCommissionSummary[] {
  const p = place(placeId);
  if (!p || !findCapability(p, 'commission_board')) return [];
  if (p.wave3StageB && (!c.craftEffective || !c.catalogScope(residentId ? c.resident(residentId) : undefined).includeWave3StageB)) {
    return [];
  }
  const bounds = jobDayBounds(c, at);
  const specs = dailyCommissionsForDate(bounds.businessDate, placeId);
  const counts = new Map<string, number>();
  if (residentId && c.economyV25SchemaReady) {
    const rows = c.db.all<{ order_code: string; cnt: number } & Row>(
      `SELECT order_code, COUNT(*) AS cnt
       FROM commission_deliveries
       WHERE resident_id = ? AND business_date = ? AND place_id = ?
       GROUP BY order_code`,
      residentId,
      bounds.businessDate,
      placeId,
    );
    for (const r of rows) counts.set(String(r.order_code), Number(r.cnt));
  }
  return specs.map((spec) => ({
    order_code: spec.orderCode,
    title: spec.title,
    item_type: spec.itemType,
    item_name: itemName(spec.itemType),
    qty: spec.qty,
    reward_yen: spec.rewardYen,
    featured: spec.featured,
    delivered_today: counts.get(spec.orderCode) ?? 0,
    max_per_resident: spec.maxPerResident,
  }));
}

/** 挑选待交付的城内合规物品行（拒收家里带出 origin_ref !== null 与借来物品）。 */
function planDeliveryItems(
  c: CityService,
  residentId: string,
  itemType: string,
  qty: number,
  preferredItemId?: string,
): { ok: true; picks: { itemId: string; qty: number }[] } | { ok: false; issue: ActivityPreflightIssue } {
  const held = heldItems(c, residentId).filter((i) => i.type === itemType);
  let eligible = held.filter((i) => i.origin_ref === null && i.borrowed_from === null);
  if (preferredItemId) {
    const target = eligible.find((i) => i.item_id === preferredItemId);
    if (target) {
      eligible = [target, ...eligible.filter((i) => i.item_id !== preferredItemId)];
    }
  }
  const eligibleQty = eligible.reduce((sum, i) => sum + i.quantity, 0);
  if (eligibleQty < qty) {
    const homeCarriedQty = held.filter((i) => i.origin_ref !== null).reduce((sum, i) => sum + i.quantity, 0);
    const borrowedQty = held
      .filter((i) => i.origin_ref === null && i.borrowed_from !== null)
      .reduce((sum, i) => sum + i.quantity, 0);
    if (eligibleQty + homeCarriedQty >= qty) {
      return {
        ok: false,
        issue: {
          code: 'PRECONDITION_FAILED',
          reason: 'carried_from_home',
          say: '从家里带出来的物品不能用来交付城内委托单。',
        },
      };
    }
    if (eligibleQty + borrowedQty >= qty) {
      return {
        ok: false,
        issue: {
          code: 'PRECONDITION_FAILED',
          reason: 'item_borrowed',
          say: '借来的物品不能用来交付委托单。',
        },
      };
    }
    return {
      ok: false,
      issue: {
        code: 'PRECONDITION_FAILED',
        reason: 'not_enough_items',
        say: `身上没有足够的${itemName(itemType)}来交付这笔委托（需要 ${qty} 件，现有 ${eligibleQty} 件）。`,
        data: { item_type: itemType, need: qty, have: eligibleQty },
      },
    };
  }
  const picks: { itemId: string; qty: number }[] = [];
  let left = qty;
  for (const row of eligible) {
    if (left <= 0) break;
    const take = Math.min(left, row.quantity);
    picks.push({ itemId: row.item_id, qty: take });
    left -= take;
  }
  return { ok: true, picks };
}

/** 委托板交付（deliver_order）只读 preflight。 */
export function preflightDeliverOrder(
  c: CityService,
  who: CityResident,
  visit: VisitRow | null,
  at: number,
  input?: { order_code?: string; item_id?: string },
): ActivityPreflightIssue | null {
  if (!c.craftEffective) {
    return { code: 'PRECONDITION_FAILED', reason: 'craft_disabled', say: '制作与委托板功能暂未开放。' };
  }
  if (who.in_city !== 1) {
    return { code: 'PRECONDITION_FAILED', reason: 'not_in_city', say: '你现在不在城里。' };
  }
  if (!who.place_id || who.trip_id !== null) {
    const trip = runningTrip(c, who.resident_id);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'in_transit',
      say: '你还在路上，到达设有委托板的地点后再交单。',
      ...(trip ? { until_ms: trip.ends_at } : {}),
    };
  }
  const active = runningActivity(c, who.resident_id);
  if (active) {
    const activeName = activityOrJobName(active.def_id);
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'busy',
      say: `你正在「${activeName}」（预计 ${c.clock(active.ends_at)} 结束），完成后再来交单。`,
      until_ms: active.ends_at,
    };
  }
  if (getActiveVenueSeat(c, who.resident_id)) {
    return { code: 'PRECONDITION_FAILED', reason: 'already_seated', say: '你正坐在牌桌边，先离桌再交单。' };
  }
  if (visit) {
    const fb = visitFundingOf(c, visit);
    if (fb.funding_mode === 'bridge_house_errand' || fb.payer === 'house') {
      return {
        code: 'PRECONDITION_FAILED',
        reason: 'house_errand_deliver_forbidden',
        say: '家用差事外出期间不能交付个人委托收款。',
      };
    }
  }

  const p = place(who.place_id);
  if (
    !p ||
    (p.wave1RyokobouGallery && !c.ryokobouGalleryEffective) ||
    (p.wave3StageB && !c.catalogScope(who).includeWave3StageB) ||
    !findCapability(p, 'commission_board')
  ) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'not_at_commission_board',
      say: '当前地点没有每日收购委托板，请前往棱光坊画廊副馆交单。',
    };
  }

  const open = placeOpen(c, p, at);
  if (!open.open) {
    const nextOpen = open.why === 'closed_rain' ? undefined : nextPlaceOpenMs(c, p, at);
    return {
      code: 'PRECONDITION_FAILED',
      reason: open.why === 'closed_rain' ? 'place_closed_rain' : 'place_closed',
      say: `${p.name}现在不营业。`,
      ...(nextOpen !== undefined ? { until_ms: nextOpen } : {}),
    };
  }

  const quota = commissionQuotaSnapshot(c, who.resident_id, at);
  if (quota.daily_used >= quota.daily_limit) {
    return {
      code: 'RATE_LIMITED',
      reason: 'commission_daily_limit',
      say: `今天已经交满 ${quota.daily_limit} 笔委托单了，明天 ${String(c.params.jobDayResetHour).padStart(2, '0')}:00 刷新后再来。`,
      until_ms: quota.day_reset_at_ms,
      data: {
        daily_used: quota.daily_used,
        daily_limit: quota.daily_limit,
        until_ms: quota.day_reset_at_ms,
        retry_at_ms: quota.day_reset_at_ms,
      },
    };
  }

  if (!input || input.order_code === undefined) return null;
  const code = input.order_code.trim();
  const board = dailyCommissionsForDate(quota.business_date, p.id);
  const spec = board.find((o) => o.orderCode === code);
  if (!spec) {
    return {
      code: 'NOT_FOUND',
      reason: 'no_such_commission',
      say: '今日委托板上没有这个单号，请查看 here.commissions 或 world_query(what="commissions")。',
    };
  }

  const deliveredForOrder = c.db.scalar(
    `SELECT COUNT(*) FROM commission_deliveries
     WHERE resident_id = ? AND business_date = ? AND place_id = ? AND order_code = ?`,
    who.resident_id,
    quota.business_date,
    p.id,
    spec.orderCode,
  );
  if (deliveredForOrder >= spec.maxPerResident) {
    return {
      code: 'PRECONDITION_FAILED',
      reason: 'commission_order_limit',
      say: `今日「${spec.title}」的个人交单上限（${spec.maxPerResident} 笔）已满，可以改交其他单或明天再来。`,
      until_ms: quota.day_reset_at_ms,
    };
  }

  const plan = planDeliveryItems(c, who.resident_id, spec.itemType, spec.qty, input.item_id?.trim() || undefined);
  if (!plan.ok) return plan.issue;

  return null;
}

/** 执行委托板交付（单事务原子提交：扣物 + sys:jobs 付款 deliver:<delivery_id> + 写交付记录 + 写信箱）。 */
export function executeDeliverOrder(
  c: CityService,
  who: CityResident,
  visit: VisitRow | null,
  at: number,
  input: { order_code: string; item_id?: string },
): Record<string, unknown> {
  const placeId = who.place_id!;
  const p = place(placeId)!;
  const code = input.order_code.trim();
  const ordersMap = ensureDailyCommissionOrders(c, placeId, at);
  const entry = ordersMap.get(code);
  if (!entry) {
    throw new CityError('NOT_FOUND', '今日委托板上没有这个单号。', 'no_such_commission');
  }
  const { orderId, spec } = entry;
  const plan = planDeliveryItems(c, who.resident_id, spec.itemType, spec.qty, input.item_id?.trim() || undefined);
  if (!plan.ok) {
    throw new CityError(plan.issue.code, plan.issue.say, plan.issue.reason, plan.issue.data);
  }

  for (const pick of plan.picks) {
    takeItems(c, who.resident_id, { itemId: pick.itemId }, pick.qty, visit?.visit_id ?? null, 'sold', {
      counterparty: `commission:${spec.orderCode}`,
    });
  }

  const deliveryId = c.id('dlv');
  const causeKey = `deliver:${deliveryId}`;
  const acct = purseOf(who.resident_id);
  ledger(
    c,
    causeKey,
    'deliver',
    spec.title,
    [
      [JOBS, -spec.rewardYen],
      [acct, spec.rewardYen],
    ],
    visit?.visit_id ?? null,
  );
  if (visit) {
    linkVisitLedger(c, causeKey, [{ visitId: visit.visit_id, accountId: acct, role: 'deliver' }], at);
  }

  c.db.run(
    `INSERT INTO commission_deliveries(
       delivery_id, order_id, business_date, place_id, order_code,
       resident_id, visit_id, item_type, qty, reward_yen, cause_key, delivered_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    deliveryId,
    orderId,
    spec.businessDate,
    placeId,
    spec.orderCode,
    who.resident_id,
    visit?.visit_id ?? null,
    spec.itemType,
    spec.qty,
    spec.rewardYen,
    causeKey,
    at,
  );

  const summary = `在${p.name}交付委托「${spec.title}」（${formatSignedKongbi(spec.rewardYen)}）：送交 ${itemName(spec.itemType)}×${spec.qty}，报酬已入钱包。`;
  if (who.origin !== 'house') {
    addInboxItem(c, {
      residentId: who.resident_id,
      kind: 'activity_result',
      placeId,
      summary,
      refKind: 'commission_delivery',
      refId: deliveryId,
      bodyText: summary,
      untrusted: false,
      createdAt: at,
    });
  } else {
    // 室友交单通过既有家域收件箱桥接（house_inbox）幂等投递交单回执，绝不携带外部 resident_id / principal_id
    const hm = c.db.get<{ actor_id: string }>('SELECT actor_id FROM house_members WHERE resident_id = ?', who.resident_id);
    if (hm) {
      const alreadySent = c.db.scalar(
        "SELECT COUNT(*) FROM house_inbox WHERE kind = 'commission_delivered' AND json_extract(payload, '$.delivery_id') = ?",
        deliveryId,
      );
      if (alreadySent === 0) {
        appendHouseInbox(
          c,
          'commission_delivered',
          {
            delivery_id: deliveryId,
            cause_key: causeKey,
            actor_id: hm.actor_id,
            recipient_actor_id: hm.actor_id,
            recipient_name: who.name,
            visit_id: visit?.visit_id ?? null,
            order_code: spec.orderCode,
            title: spec.title,
            place_id: placeId,
            place_name: p.name,
            item_type: spec.itemType,
            item_name: itemName(spec.itemType),
            qty: spec.qty,
            reward_yen: spec.rewardYen,
            summary,
            delivered_at_ms: at,
            untrusted: false,
          },
          at,
        );
      }
    }
  }

  const quota = commissionQuotaSnapshot(c, who.resident_id, at);
  c.emitTo(
    [who.resident_id],
    'commission_delivered',
    {
      delivery_id: deliveryId,
      order_code: spec.orderCode,
      title: spec.title,
      place: placeId,
      place_name: p.name,
      item_type: spec.itemType,
      item_name: itemName(spec.itemType),
      qty: spec.qty,
      reward_yen: spec.rewardYen,
      cause_key: causeKey,
      daily_used: quota.daily_used,
      daily_limit: quota.daily_limit,
    },
    at,
  );

  return {
    status: 'completed',
    delivery_id: deliveryId,
    order_code: spec.orderCode,
    title: spec.title,
    place: placeId,
    item_type: spec.itemType,
    item_name: itemName(spec.itemType),
    qty: spec.qty,
    reward_yen: spec.rewardYen,
    cause_key: causeKey,
    daily_used: quota.daily_used,
    daily_limit: quota.daily_limit,
    purse_yen: wallet(c, who.resident_id).balance,
  };
}

/** world_query what="commissions"：查询当前全城已开放委托板地点的今日收购单与个人每日额度。 */
export function queryCommissions(
  c: CityService,
  who: CityResident | undefined,
  at: number,
  placeFilter?: string,
  viewer: Pick<CityResident, 'origin'> | undefined = who,
): {
  business_date: string;
  boards: Array<{
    place_id: string;
    place_name: string;
    area: string;
    open_now: boolean;
    orders: PlaceCommissionSummary[];
  }>;
  quota?: CommissionQuotaSnapshot;
} {
  const bounds = jobDayBounds(c, at);
  const boardPlaces = placesWithCapability('commission_board', c.publicPlaceFilter(viewer));
  const boards = boardPlaces
    .filter(({ place: p }) => !placeFilter || p.id === placeFilter || p.area === placeFilter)
    .map(({ place: p }) => ({
      place_id: p.id,
      place_name: p.name,
      area: p.area,
      open_now: placeOpen(c, p, at).open,
      orders: projectPlaceCommissions(c, p.id, who?.resident_id, at),
    }));
  return {
    business_date: bounds.businessDate,
    boards,
    ...(who ? { quota: commissionQuotaSnapshot(c, who.resident_id, at) } : {}),
  };
}

/** 室友结算单（Settlement.income_summary）中的委托交付收入条目，供 jobs.ts#incomeSummaryOfVisit 合并。 */
export function deliverIncomeSummaryOfVisit(c: CityService, visit: VisitRow): SettlementIncomeEntry | null {
  // 历史已入账明细按 v33 表是否存在与访程账本核验，不以新增交单的功能开关为条件，避免关开关重启后漏报未返程室友的已入账交单收入
  if (!c.economyV25SchemaReady) return null;
  const accountId = purseOf(visit.resident_id);
  const rows = c.db.all<
    {
      cause_key: string;
      label: string;
      delta: number;
      created_at: number;
    } & Row
  >(
    `SELECT t.cause_key, t.label, e.delta, t.created_at
     FROM ledger_transactions t
     JOIN ledger_entries e ON e.transaction_id = t.transaction_id
     WHERE t.visit_id = ?
       AND t.kind = 'deliver'
       AND e.account_id = ?
       AND e.delta > 0
     ORDER BY t.created_at ASC, t.transaction_id ASC`,
    visit.visit_id,
    accountId,
  );
  if (rows.length === 0) return null;

  const entries: SettlementIncomeItem[] = [];
  let totalYen = 0;
  for (const r of rows) {
    const causeKey = String(r.cause_key);
    const yen = Number(r.delta);
    totalYen += yen;
    const deliveryId = causeKey.startsWith('deliver:') ? causeKey.slice('deliver:'.length) : causeKey;
    const dlv = c.db.get<{ order_code: string; place_id: string; delivered_at: number } & Row>(
      'SELECT order_code, place_id, delivered_at FROM commission_deliveries WHERE delivery_id = ?',
      deliveryId,
    );
    const placeId = dlv ? String(dlv.place_id) : '';
    const p = placeId ? place(placeId) : undefined;
    entries.push({
      cause_key: causeKey,
      activity_id: deliveryId,
      def_id: dlv ? String(dlv.order_code) : '',
      name: String(r.label),
      place_id: placeId,
      place_name: p?.name ?? placeId,
      yen,
      finished_at_ms: dlv ? Number(dlv.delivered_at) : Number(r.created_at),
    });
  }

  return {
    kind: 'deliver',
    cause_prefix: 'deliver:',
    what: '委托交付',
    yen: totalYen,
    shifts: entries.length,
    entries,
  };
}

/** 对账核对：每笔 commission_deliveries 均须有唯一一笔 deliver:<delivery_id> 账本入账。 */
export function checkCraftCommissionsReconcile(
  c: CityService,
  err: (code: string, detail: Record<string, unknown>) => void,
): void {
  if (!c.economyV25SchemaReady) return;
  const unpaid = c.db.all<{ delivery_id: string; cause_key: string; resident_id: string } & Row>(
    `SELECT d.delivery_id, d.cause_key, d.resident_id
     FROM commission_deliveries d
     WHERE NOT EXISTS (
       SELECT 1 FROM ledger_transactions t
       WHERE t.cause_key = d.cause_key AND t.kind = 'deliver'
     )`,
  );
  for (const row of unpaid) {
    err('commission_missing_payout', {
      delivery_id: String(row.delivery_id),
      cause_key: String(row.cause_key),
      resident_id: String(row.resident_id),
    });
  }
}
