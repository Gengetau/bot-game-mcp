import { findCatalogedAreaTarget, resolvePublicPlaceInput, type Place, type PublicPlaceFilterOpts } from './catalog.js';
import { CityError, areaNotOpenError, cityBadRequest } from './errors.js';
import type { CityResident, CityService } from './service.js';

/** 候选仅来自调用者可见的公开目录，预检与提交都只回显编号和名称。 */
export function ambiguousPlaceIssue(places: Place[]) {
  return {
    code: 'BAD_REQUEST' as const,
    reason: 'ambiguous_place',
    say: '有不止一个地点匹配这个名字，请传明确的地点编号。',
    data: { candidates: places.map(({ id, name }) => ({ id, name })) },
  };
}

export function uniquePublicPlace(raw: string, filter: PublicPlaceFilterOpts) {
  const resolved = resolvePublicPlaceInput(raw, filter);
  if (resolved && 'ambiguous' in resolved) {
    const issue = ambiguousPlaceIssue(resolved.ambiguous);
    throw cityBadRequest(issue.say, issue.reason, issue.data);
  }
  return resolved;
}

/** 新旧动作管线共用 travel 的地点解析与报错，保留在建片区和旅行示例的原有语义。 */
export function resolveTravelTarget(c: CityService, who: CityResident, raw: string) {
  const resolved = resolvePublicPlaceInput(raw, c.publicPlaceFilter(who));
  if (!resolved) {
    if (c.expansionCatalogedWardsEnabled) {
      const catArea = findCatalogedAreaTarget(raw, c.catalogScope(who));
      if (catArea) return areaNotOpenError(catArea);
    }
    return new CityError('NOT_FOUND', '没有这个地方。看视图里 here.exits 列出的地点编号，也可以写地点的中文名。', 'no_such_place');
  }
  if ('ambiguous' in resolved) {
    const { candidates } = ambiguousPlaceIssue(resolved.ambiguous).data;
    return cityBadRequest(
      `目的地名称匹配到多个地点：${candidates.map((x) => `${x.name}（${x.id}）`).join('、')}。请改用具体地点编号。`,
      'ambiguous_place',
      {
        candidates,
        fix: `请改用候选列表里的具体地点编号，例如 "${candidates[0]!.id}"。`,
        example: { type: 'travel', to: candidates[0]!.id },
      },
    );
  }
  return resolved;
}
