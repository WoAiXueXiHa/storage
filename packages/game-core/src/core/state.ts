import type {
  ActionErrorCode,
  ActionFailure,
  ActionResult,
  DailyActivity,
  DomainEvent,
  GameState,
  WarehouseState,
} from './types.js';

export function activeWarehouse(state: GameState): WarehouseState {
  return state.warehouses[state.activeWarehouseId]!;
}

export function warehouseResult(
  state: GameState,
  warehouse: WarehouseState,
  events: DomainEvent[],
): ActionResult {
  return {
    ok: true,
    nextState: {
      ...state,
      warehouses: { ...state.warehouses, [state.activeWarehouseId]: warehouse },
    },
    events,
  };
}

export function failure(code: ActionErrorCode, message: string): ActionFailure {
  return { ok: false, error: { code, message } };
}

export function positiveQuantity(quantity: number): boolean {
  return Number.isSafeInteger(quantity) && quantity > 0;
}

export function emptyActivity(): DailyActivity {
  return {
    revenue: 0,
    purchaseSpend: 0,
    putawayFees: 0,
    pickingFees: 0,
    totalSteps: 0,
    fifoViolations: 0,
  };
}
