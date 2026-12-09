import { useCallback, useMemo, useState } from 'react';
import type { CustomerOrder, Pick, StagingPick, RoutingPolicy } from '@storage/game-core';
import type { DispatchMode } from './DispatchClipboard';

/** Only local clipboard state; picking a shelf or switching orders never dispatches a command. */
export function useDispatchDraft(openOrders: readonly CustomerOrder[]) {
  const [dispatchMode, setDispatchMode] = useState<DispatchMode>('order');
  const [batchOrderIds, setBatchOrderIds] = useState<string[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState(openOrders[0]?.id);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [stagingPicks, setStagingPicks] = useState<StagingPick[]>([]);
  const [routing, setRouting] = useState<RoutingPolicy>('return');
  const [fifoOn, setFifoOn] = useState(false);
  const selectedOrder = openOrders.find((o) => o.id === selectedOrderId) ?? openOrders[0];
  const selectedBatchOrders = useMemo(
    () => openOrders.filter((o) => batchOrderIds.includes(o.id)),
    [openOrders, batchOrderIds],
  );
  const clearPicks = useCallback(() => {
    setPicks([]);
    setStagingPicks([]);
  }, []);
  function changeDispatchMode(mode: DispatchMode) {
    if (mode === dispatchMode) return;
    if (mode === 'batch' && selectedBatchOrders.length < 2)
      setBatchOrderIds(openOrders.slice(0, 2).map((o) => o.id));
    setDispatchMode(mode);
    clearPicks();
  }
  function selectOrder(id: string) {
    if (selectedOrder?.id === id) return;
    setSelectedOrderId(id);
    clearPicks();
  }
  function toggleBatchOrder(id: string) {
    const ids = selectedBatchOrders.map((o) => o.id);
    setBatchOrderIds(ids.includes(id) ? ids.filter((selected) => selected !== id) : [...ids, id]);
    clearPicks();
  }
  return {
    dispatchMode,
    setDispatchMode,
    selectedOrder,
    setSelectedOrderId,
    selectedBatchOrders,
    setBatchOrderIds,
    picks,
    setPicks,
    stagingPicks,
    setStagingPicks,
    routing,
    setRouting,
    fifoOn,
    setFifoOn,
    clearPicks,
    changeDispatchMode,
    selectOrder,
    toggleBatchOrder,
  };
}
