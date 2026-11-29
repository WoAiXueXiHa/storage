import {
  type ActionFailure,
  type GameAction,
  type GameState,
  type NeighborObservation,
  type ParkState,
  type Point,
  type PutawayPreview,
  type SkuId,
  SKUS,
} from '@storage/game-core';

export type PutawayResult = PutawayPreview | ActionFailure;

export type ParkGame = GameState & { park: ParkState };
type WithoutId<T> = T extends GameAction ? Omit<T, 'actionId'> : never;
export type Act = (command: WithoutId<GameAction>) => boolean;

export interface StationProps {
  state: ParkGame;
  act: Act;
}

export interface ForkliftStop {
  x: number;
  y: number;
  carrySku?: SkuId | null;
  popupText?: string;
}

export interface ForkliftMission {
  id: string;
  sprite: 'forklift' | 'forklift-neighbor' | 'forklift-rental';
  stops: ForkliftStop[];
  speed?: number;
}

export interface WorldPopup {
  id: string;
  x: number;
  y: number;
  text: string;
  tone?: 'good' | 'warn' | 'gold';
}

export const art = (name: string) => import.meta.env.BASE_URL + 'art/' + name + '.png';

export const personalities = {
  rational: '老陈 · 只算账',
  reciprocal: '林叔 · 重人情',
  opportunistic: '周老板 · 趁火打劫',
};

export const moods = { friendly: '和气', neutral: '平静', cold: '冷淡' };

export const phases = {
  morning: '早间',
  bidding: '暗标',
  dispatch: '发运',
  evening: '晚间',
};

export const phaseTitles = {
  morning: '早间收货',
  bidding: '上午暗标',
  dispatch: '白天发运',
  evening: '晚间订货',
};

export function requestText(request: NeighborObservation['activeRequest']) {
  if (!request) return '暂无求助';
  return request.topic === 'borrow_forklift'
    ? '求借 1 台叉车'
    : '求购' + SKUS[request.skuId].name + ' × ' + request.quantity;
}

export type ActiveOverlay =
  null | 'dispatch' | 'neighbor' | 'bulletin' | 'rental' | 'desk' | 'guide';

export interface WorldRoutePreview {
  points: Point[];
  label?: string;
  ok: boolean;
}
