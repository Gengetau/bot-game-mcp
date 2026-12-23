import { enterCity, findPrincipal, issueCityTicket } from '../../src/city/residents.js';
import { Bot, makeCity, T0, type CityTest, type CityTestOpts } from './helpers.js';

export function human(t: CityTest, name: string) {
  const id = 'web-01';
  issueCityTicket(t.c, { userId: id, name });
  const p = findPrincipal(t.c, { id })!;
  const { resident } = enterCity(t.c, p, { name, entry: 'ryokogai:station' });
  return new Bot(t, resident.resident_id, p.principal_id, name);
}

const off = { enabled: false };

// Explicit settings keep the regression fixtures independent of ambient feature flags.
export function ticketCity(opts: CityTestOpts = {}) {
  return makeCity({
    at: T0, seed: 'tickets', fetchWeather: null, clearClosedPlaces: true,
    takeout: off, ownerDates: { ...off, menu: off, atTable: off },
    capabilityRegistry: off, activities: off, housing: { ...off, houseDoor: off },
    wave1: { skyportPier: off, hiyorizakaBatch2: off },
    expansion: { catalogedWards: false, wave3StageA: false, wave3StageARoommates: false,
      wave3StageB: false, wave3StageBRoommates: false },
    transit: { multimodal: false }, ownerPage: off, ownerAccounts: off,
    notices: off, invites: off, transferGuard: { sameAccount: false }, law: off, civic: off,
    ugc: off, inbox: off, jobs: off, craft: off, consignment: off, trade: off,
    calendar: off, appointments: off, treats: off, chronicle: off,
    finance: { ...off, houseEnabled: false }, venue: { automaton: false }, buffs: false,
    ...opts,
  });
}
