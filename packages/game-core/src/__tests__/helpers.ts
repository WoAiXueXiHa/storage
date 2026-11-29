import { expect } from 'vitest';
import { dispatchAction } from '../index.js';
import type { ActionErrorCode, GameAction, GameState } from '../index.js';

type WithoutId<T> = T extends GameAction ? Omit<T, 'actionId'> : never;
type Input = WithoutId<GameAction>;

export function player(state: GameState) {
  return state.warehouses.player!;
}

export function command(state: GameState, input: Input): GameAction {
  return { ...input, actionId: `action-${state.version + 1}` };
}

export function step(state: GameState, input: Input) {
  const result = dispatchAction(state, command(state, input));
  if (!result.ok) throw new Error(`${result.error.code} ${result.error.message}`);
  return result.nextState;
}

export function rejected(state: GameState, input: Input, code: ActionErrorCode) {
  const before = JSON.stringify(state);
  const result = dispatchAction(state, command(state, input));
  expect(result).toStrictEqual({ ok: false, error: { code, message: expect.any(String) } });
  expect(JSON.stringify(state)).toBe(before);
}

export function freezeDeep(value: unknown) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freezeDeep);
  }
}

export const end = { type: 'END_DAY', payload: {} } as const;
