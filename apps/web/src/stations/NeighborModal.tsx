import { useEffect, useState } from 'react';
import {
  getNeighborObservation,
  SKUS,
  SKU_IDS,
  PARK_ECONOMY,
  type NegotiationTopic,
  type NeighborHelpRequest,
  type SkuId,
  type SlotId,
  type Pick,
} from '@storage/game-core';
import { art, personalities, moods, requestText, type StationProps } from '../parkUi';
import { Quantity, money } from '../ui';

export const topics: Record<NegotiationTopic, string> = {
  borrow_forklift: '借车',
  buy_stock: '买余货',
  sell_expiring: '匀鲜货',
  respond_request: '回应求助',
};

const topicFullNames: Record<NegotiationTopic, string> = {
  borrow_forklift: '向隔壁借车',
  buy_stock: '向隔壁买余货',
  sell_expiring: '匀出临期鲜货',
  respond_request: '回应 B 仓求助',
};

function buildDialogue(
  personality: 'rational' | 'reciprocal' | 'opportunistic',
  mood: 'friendly' | 'neutral' | 'cold',
  idleForklifts: number,
  topic: NegotiationTopic,
  request: NeighborHelpRequest | null,
  lastCounter: number | null,
  closed: boolean,
  phase: string,
): string {
  if (phase !== 'dispatch') {
    return '“急单还没开标呢，等上午定下各自生意，白天发运时再来窗口聊合作。”';
  }
  if (closed) {
    return lastCounter !== null
      ? `“今天这桩就谈到这儿吧，最后报的 ${money(lastCounter)} 我也记下了，明天看机会。”`
      : '“今天这笔事儿就算了结了，各忙各的吧。”';
  }
  if (lastCounter !== null) {
    if (personality === 'opportunistic') {
      return `“这价太薄啦，我可不做赔本买卖！诚心要就按 ${money(lastCounter)} 来。”`;
    }
    if (personality === 'rational') {
      return `“我按成本和空车机会算了笔账，${money(lastCounter)} 是合理价，你看着定。”`;
    }
    return `“老弟，咱们邻里照应归照应，但账总得过得去——你看 ${money(lastCounter)} 行不？”`;
  }
  if (topic === 'respond_request' && request) {
    return `“正好找你搭把手！我这边急缺，想问你${requestText(request)}，你开个实诚价？”`;
  }
  if (topic === 'borrow_forklift') {
    if (idleForklifts <= 0) {
      return '“我自个儿车都紧巴巴跑着呢，眼下门内没闲车可借了。”';
    }
    if (mood === 'friendly') {
      return `“老弟，昨天那笔合作痛快！我们里正好闲着 ${idleForklifts} 台车，你出个实在价，合适我马上把车开过院子帮你装！”`;
    }
    if (mood === 'cold') {
      return `“闲车倒是有 ${idleForklifts} 台，不过之前交情一般，价码合适我才肯放车。”`;
    }
    return `“门内闲着 ${idleForklifts} 台叉车，今天你想借的话，报个整笔租金听听？”`;
  }
  if (topic === 'buy_stock') {
    return '“你要补哪样货、要多少件？单价合适、我仓里有富余的话当场点清给你拉走。”';
  }
  return '“有明天就到期的鲜货？发我货位和单价，能转手我就吃下来。”';
}

function OfferForm({
  state,
  act,
  topic,
  request,
  onClose,
}: StationProps & {
  topic: NegotiationTopic;
  request: NeighborHelpRequest | null;
  onClose: () => void;
}) {
  const [price, setPrice] = useState(NaN);
  const [quantity, setQty] = useState(1);
  const [skuId, setSku] = useState<SkuId>('drink');

  const slots = Object.values(state.warehouses.player!.slots);
  const fresh = slots.filter(
    (s) => s.batch?.remainingDays === 1 && SKUS[s.batch.skuId].storageClass === 'chilled',
  );
  const [slotId, setSlot] = useState<SlotId | undefined>(fresh[0]?.id);
  const [picks, setPicks] = useState<Pick[]>([]);
  const talk = state.park.neighbor.todayTalks[topic];
  const units = topic === 'buy_stock' || topic === 'sell_expiring';

  function offer() {
    switch (topic) {
      case 'borrow_forklift':
        return act({ type: 'NEGOTIATE_NEIGHBOR', payload: { topic, offerPrice: price } });
      case 'buy_stock':
        return act({
          type: 'NEGOTIATE_NEIGHBOR',
          payload: { topic, skuId, quantity, offerUnitPrice: price },
        });
      case 'sell_expiring':
        return (
          slotId &&
          act({
            type: 'NEGOTIATE_NEIGHBOR',
            payload: { topic, slotId, quantity, askUnitPrice: price },
          })
        );
      case 'respond_request':
        return act({
          type: 'RESPOND_NEIGHBOR_REQUEST',
          payload:
            request?.topic === 'buy_stock'
              ? { accept: true, askPrice: price, picks }
              : { accept: true, askPrice: price },
        });
    }
  }

  return (
    <div className="rpg-offer-zone">
      {topic === 'buy_stock' && (
        <label className="rpg-field">
          商品
          <select value={skuId} onChange={(e) => setSku(e.target.value as SkuId)}>
            {SKU_IDS.map((s) => (
              <option key={s} value={s}>
                {SKUS[s].name}
              </option>
            ))}
          </select>
        </label>
      )}

      {topic === 'sell_expiring' &&
        (fresh.length > 0 ? (
          <label className="rpg-field">
            临期鲜货
            <select value={slotId} onChange={(e) => setSlot(e.target.value as SlotId)}>
              {fresh.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.id} · {SKUS[s.batch!.skuId].name} × {s.batch!.quantity}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="rpg-note-muted">架上暂无剩余 1 天的鲜货。</span>
        ))}

      {topic === 'respond_request' && request?.topic === 'buy_stock' && (
        <div className="rpg-pick-list">
          {slots
            .filter((s) => s.batch?.skuId === request.skuId)
            .map((s) => {
              const picked = picks.find((p) => p.slotId === s.id);
              return (
                <div className="rpg-pick-item" key={s.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={!!picked}
                      onChange={() =>
                        setPicks(
                          picked
                            ? picks.filter((p) => p !== picked)
                            : [...picks, { slotId: s.id, quantity: 1 }],
                        )
                      }
                    />
                    {s.id} ({s.batch!.quantity}件)
                  </label>
                  {picked && (
                    <Quantity
                      label={s.id + '供货数量'}
                      value={picked.quantity}
                      max={s.batch!.quantity}
                      change={(q) =>
                        setPicks(picks.map((p) => (p === picked ? { ...p, quantity: q } : p)))
                      }
                    />
                  )}
                </div>
              );
            })}
          {!slots.some((s) => s.batch?.skuId === request.skuId) && (
            <span className="rpg-note-muted">架上暂无所需商品。</span>
          )}
        </div>
      )}

      {(topic !== 'respond_request' || request) && (
        <div className="rpg-offer-row">
          {units && (
            <label className="rpg-field">
              数量
              <Quantity label="协商数量" value={quantity} change={setQty} />
            </label>
          )}
          <label className="rpg-field">
            {units
              ? '我方单价 ¥'
              : topic === 'borrow_forklift' || request?.topic === 'borrow_forklift'
                ? '我方报价 ¥'
                : '整单报价 ¥'}
            <input
              type="number"
              placeholder="出价"
              value={Number.isNaN(price) ? '' : price}
              onChange={(e) => setPrice(e.target.valueAsNumber)}
            />
          </label>
          <button
            type="button"
            className="primary"
            disabled={
              Number.isNaN(price) ||
              (topic === 'respond_request' && request?.topic === 'buy_stock' && !picks.length) ||
              talk.closed ||
              (topic === 'sell_expiring' && !fresh.length)
            }
            onClick={offer}
          >
            递出报价
          </button>
          {topic === 'respond_request' && (
            <button
              type="button"
              disabled={talk.closed}
              onClick={() => act({ type: 'RESPOND_NEIGHBOR_REQUEST', payload: { accept: false } })}
            >
              拒绝求助
            </button>
          )}
          <button type="button" onClick={onClose}>
            再想想
          </button>
          <small className="rpg-round-meta">
            {talk.closed
              ? '今日协商已结束'
              : `剩 ${PARK_ECONOMY.maxNegotiationRounds - talk.rounds} 轮`}
            {talk.lastCounter !== null && ` · 上次还价 ${money(talk.lastCounter)}`}
          </small>
        </div>
      )}
    </div>
  );
}

export function NeighborModal({ state, act, close }: StationProps & { close: () => void }) {
  const n = state.park.neighbor;
  const obs = getNeighborObservation(state);
  const [topic, setTopic] = useState<NegotiationTopic>(
    obs.activeRequest ? 'respond_request' : 'borrow_forklift',
  );
  const [showMemory, setShowMemory] = useState(false);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  const sorted: NegotiationTopic[] = obs.activeRequest
    ? ['respond_request', 'borrow_forklift', 'buy_stock', 'sell_expiring']
    : ['borrow_forklift', 'buy_stock', 'sell_expiring', 'respond_request'];

  const talk = n.todayTalks[topic];
  const line = buildDialogue(
    n.personality,
    obs.mood,
    obs.idleForklifts,
    topic,
    obs.activeRequest,
    talk.lastCounter,
    talk.closed,
    state.park.phase,
  );

  return (
    <section className="rpg-dialog" role="dialog" aria-label="B 仓协商窗">
      <div className="rpg-portrait-col">
        <div className="rpg-portrait-frame">
          <img src={art('boss-' + n.personality)} alt={personalities[n.personality]} />
        </div>
        <div className="rpg-nameplate">{personalities[n.personality]}</div>
      </div>

      <div className="rpg-content-col">
        <div className="rpg-top-bar">
          <div className="rpg-badges">
            <span className={'rpg-mood-tag ' + obs.mood}>
              神态：{moods[obs.mood]}{' '}
              {obs.mood === 'friendly' ? '♥' : obs.mood === 'cold' ? '!' : '·'}
            </span>
            <span className="rpg-idle-tag">闲置叉车 {obs.idleForklifts} 台</span>
            {obs.activeRequest && (
              <span className="rpg-help-tag">求助：{requestText(obs.activeRequest)}</span>
            )}
          </div>
          <div className="rpg-top-actions">
            <button
              type="button"
              className="rpg-mem-btn"
              aria-pressed={showMemory}
              onClick={() => setShowMemory((v) => !v)}
            >
              往来记忆 ({n.memory.length})
            </button>
            <button type="button" className="icon-close" onClick={close} aria-label="离开协商窗">
              ×
            </button>
          </div>
        </div>

        {showMemory ? (
          <div className="rpg-memory-box">
            {n.memory.length > 0 ? (
              <ul className="lines">
                {[...n.memory].reverse().map((m, i) => (
                  <li key={i}>
                    <span>
                      第 {m.day} 天 · {topicFullNames[m.topic]}
                    </span>
                    <b>
                      {m.outcome === 'deal' ? '成交' : '未成交'} · {money(m.price)}
                    </b>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="rpg-note-muted">两仓还没有往来记录。</p>
            )}
          </div>
        ) : (
          <>
            <p className="rpg-speech">{line}</p>

            {state.park.phase === 'dispatch' ? (
              <>
                <div className="rpg-topic-row">
                  {sorted.map((t) => (
                    <button
                      key={t}
                      type="button"
                      className={t === 'respond_request' && obs.activeRequest ? 'help-tab' : ''}
                      aria-pressed={topic === t}
                      onClick={() => setTopic(t)}
                    >
                      {topics[t]}
                    </button>
                  ))}
                </div>
                <OfferForm
                  key={topic}
                  state={state}
                  act={act}
                  topic={topic}
                  request={obs.activeRequest}
                  onClose={close}
                />
              </>
            ) : (
              <div className="rpg-offer-row">
                <button type="button" onClick={close}>
                  先回仓忙手头活
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
