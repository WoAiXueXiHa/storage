import { useMemo, useState } from 'react';
import { dispatchAction, SKUS } from '@storage/game-core';
import type { StationProps } from '../parkUi';
import { money } from '../ui';
import { MarketBoard } from '../WorkPanel';

export function BulletinModal({ state, act }: StationProps) {
  const { phase, rushOrder: r } = state.park;
  const bidding = phase === 'morning' || phase === 'bidding';
  const [goods, setGoods] = useState('');
  const [service, setService] = useState('');

  const bid = {
    pass: false as const,
    goodsBid: goods === '' ? NaN : Number(goods),
    serviceBid: service === '' ? NaN : Number(service),
  };

  const bidPreview = useMemo(() => {
    if (!bidding || !goods || !service) return null;
    const preview = dispatchAction(state, {
      type: 'SUBMIT_RUSH_BID',
      actionId: 'preview',
      payload: { pass: false, goodsBid: Number(goods), serviceBid: Number(service) },
    });
    return preview.ok
      ? { ok: true as const, total: preview.nextState.park!.rushOrder.playerBid!.totalBid }
      : { ok: false as const, message: preview.error.message };
  }, [state, bidding, goods, service]);

  return (
    <div className="cork-board-layout">
      <article className="kraft-poster">
        <span className="poster-pin left" aria-hidden="true" />
        <span className="poster-pin right" aria-hidden="true" />
        <div className="poster-kicker">第 {state.day} 天 · 当日紧急货运单（价低者得）</div>
        <h3 className="poster-title">
          【当日急单】{r.items.map((i) => SKUS[i.skuId].name + ' × ' + i.quantity).join('、')}
        </h3>
        <div className="poster-meta">
          <span>发运占用：{r.workloadSlots} 格（1 台车）</span>
          <span>
            客户封顶价：<strong>{money(r.ceilingPrice)}</strong>
          </span>
        </div>

        <hr className="poster-rule" />

        {bidding ? (
          <>
            <p className="poster-prompt">请自行核算进货、拣货与车位成本后，手填密封信封：</p>
            {phase === 'morning' && (
              <div className="form-line">
                <button type="button" onClick={() => act({ type: 'ENTER_BIDDING', payload: {} })}>
                  先结束早班理货 · 进入上午暗标
                </button>
              </div>
            )}
            <div className="poster-bid-row">
              <label>
                货品报价 ¥{' '}
                <input
                  type="number"
                  placeholder="金额"
                  value={goods}
                  onChange={(e) => setGoods(e.target.value)}
                />
              </label>
              <span className="plus-sign">+</span>
              <label>
                发运与服务报价 ¥{' '}
                <input
                  type="number"
                  placeholder="金额"
                  value={service}
                  onChange={(e) => setService(e.target.value)}
                />
              </label>
            </div>
            <div className="poster-total-line">
              <strong>
                = 密封总价：
                {bidPreview === null ? (
                  '—'
                ) : bidPreview.ok ? (
                  money(bidPreview.total)
                ) : (
                  <span className="urgent">{bidPreview.message}</span>
                )}
              </strong>
            </div>
            <div className="form-line">
              <button
                type="button"
                className="wax-seal-btn"
                disabled={goods === '' || service === '' || (bidPreview !== null && !bidPreview.ok)}
                onClick={() => act({ type: 'SUBMIT_RUSH_BID', payload: bid })}
              >
                ★ 盖章投出密封暗标
              </button>
              <button
                type="button"
                onClick={() => act({ type: 'SUBMIT_RUSH_BID', payload: { pass: true } })}
              >
                放弃不抢（留车等邻居求助）
              </button>
            </div>
          </>
        ) : (
          <section className="bid-result-box">
            <h4>今日开标回放</h4>
            <p>
              A 仓 ·{' '}
              {r.playerBid
                ? '货品 ' +
                  money(r.playerBid.goodsBid) +
                  ' ＋ 发运与服务 ' +
                  money(r.playerBid.serviceBid) +
                  '，合计 ' +
                  money(r.playerBid.totalBid)
                : '弃标'}
            </p>
            <p>B 仓 · {r.neighborBid === null ? '弃标' : money(r.neighborBid)}</p>
            <strong className="bid-winner-banner">
              {r.winner === 'player'
                ? 'A 仓中标 · ' + money(r.playerBid!.totalBid)
                : r.winner === 'rival-b'
                  ? 'B 仓中标 · ' + money(r.neighborBid!)
                  : '本次流标'}
            </strong>
          </section>
        )}
      </article>

      <section className="kraft-market-note">
        <h3>
          明日行情速报 <small>箭头为明日相对今日的涨跌</small>
        </h3>
        <MarketBoard state={state} />
      </section>
    </div>
  );
}
