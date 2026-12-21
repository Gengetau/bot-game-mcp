import type { CityService } from './service.js';

export const generationKey = (id: string) => 'owner-home:generation:v1:' + id;

export function homeBond(c: CityService, residentId: string, accountId: string, boundAtMs: number) {
  return c.hmacHex(JSON.stringify(['owner-home:v1', residentId, accountId, boundAtMs, c.db.getMeta(generationKey(residentId))]));
}
