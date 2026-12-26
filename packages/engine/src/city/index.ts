/**
 * 晴空都城市世界的入口。设计和接口契约见 docs/CITY.md，桥接协议见 docs/city/bridge-v1.schema.json。
 */
import { installCivic } from './civic.js';
import { installFinance } from './finance.js';
import { installTreats } from './treats.js';
import { installUgc } from './ugc.js';
import { installInbox } from './inbox.js';
import { installMicroEvents } from './micro-events.js';
import { numberSettledResidents } from './onboarding.js';
import { installChronicle } from './chronicle.js';
import { installRegionEvents } from './region-events.js';
import { installActions } from './actions.js';
import { installActivities } from './activities.js';
import { installAppointments } from './appointments.js';
import { installCalendar } from './calendar.js';
import { installConsignment } from './consignment.js';
import { installHousing } from './housing.js';
import { ensureSystemAccounts } from './ledger.js';
import { installOwnerAccounts } from './owner-accounts.js';
import { installOwnerDates } from './owner-dates.js';
import { installOwnerManage } from './owner-manage.js';
import { resolveCityParams } from './params.js';
import { installReconcile } from './reconcile.js';
import { ensureHouseMembers, installResidents } from './residents.js';
import { CityService, type CityOptions } from './service.js';
import { recordCatalogActivation } from './stamps.js';
import { installTakeout } from './takeout.js';
import { installTraces } from './traces.js';
import { installTrade } from './trade.js';
import { installClosing } from './closing.js';
import { installBountyViews } from './bounty-views.js';
import { installTrips } from './trips.js';
import { installVenueGames } from './venue-games.js';
import { installVisits } from './visits.js';
import { installWeather, openMeteoFetcher } from './weather.js';

/** 建一个城市世界（还没有开始恢复：调用方接着调 start() 或 startSync()）。 */
export function createCity(opts: CityOptions): CityService {
  const params = resolveCityParams(opts.params ?? {});
  const fetchWeather =
    opts.fetchWeather !== undefined
      ? opts.fetchWeather
      : params.weatherSource === 'qingkong'
        ? undefined
        : openMeteoFetcher;
  const c = new CityService({ ...opts, fetchWeather });
  try {
    // 系统账户和身份映射要先于一切：启动恢复补跑到期作业时会用到
    c.hooks.recover.push((now) => {
      ensureSystemAccounts(c);
      ensureHouseMembers(c);
      numberSettledResidents(c);
      recordCatalogActivation(c, now);
    });
    installTrips(c);
    installVisits(c);
    installResidents(c);
    installActions(c);
    installTraces(c);
    installWeather(c);
    installReconcile(c);
    installVenueGames(c);
    installTakeout(c);
    installOwnerDates(c);
    installOwnerAccounts(c);
    installHousing(c);
    installActivities(c);
    installChronicle(c);
    installRegionEvents(c);
    installFinance(c);
    installCivic(c);
    installTreats(c);
    installMicroEvents(c);
    installUgc(c);
    installInbox(c);
    installOwnerManage(c);
    installConsignment(c);
    installTrade(c);
    installCalendar(c);
    installClosing(c);
    installBountyViews(c);
    installAppointments(c);
  } catch (e) {
    c.close();
    throw e;
  }
  return c;
}

export * from './action-docs.js';
export * from './civic.js';
export * from './finance.js';
export * from './treats.js';
export * from './action-registry.js';
export * from './actions.js';
export * from './activities.js';
export * from './activity-catalog.js';
export * from './appointments.js';
export * from './calendar-catalog.js';
export * from './calendar.js';
export * from './catalog.js';
export * from './client-ip.js';
export * from './consignment.js';
export * from './craft.js';
export * from './currency.js';
export * from './currency-panel.js';
export { CITY_SCHEMA, CITY_SCHEMA_VERSION } from './db.js';
export * from './errors.js';
export * from './enforcement.js';
export * from './feedback.js';
export * from './housing.js';
export * from './housing-door.js';
export * from './inbox.js';
export * from './job-catalog.js';
export * from './jobs.js';
export * from './join.js';
export * from './law-cases.js';
export * from './laws.js';
export * from './ledger.js';
export * from './mappings.js';
export * from './micro-events.js';
export * from './moderation.js';
export * from './notices.js';
export { onboardingView, phoneOf } from './onboarding.js';
export * from './owner-accounts.js';
export * from './owner-dates.js';
export * from './owner-manage.js';
export * from './owner-page.js';
export * from './owner-privacy.js';
export * from './owner-scenes.js';
export * from './packs/index.js';
export * from './params.js';
export * from './place-atmosphere.js';
export * from './portal.js';
export * from './public-media.js';
export * from './recipe-catalog.js';
export * from './reconcile.js';
export * from './region-events.js';
export * from './residents.js';
export * from './service.js';
export * from './stamps.js';
export * from './takeout.js';
export * from './text-guard.js';
export * from './text-view.js';
export * from './traces.js';
export * from './trade.js';
export * from './transfer-guard.js';
export * from './trips.js';
export * from './ugc.js';
export * from './venue-games.js';
export * from './views.js';
export * from './visits.js';
export * from './wallet-migration.js';
export * from './weather.js';
