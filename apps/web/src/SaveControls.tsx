import { useState } from 'react';
import type { NeighborPersonality } from '@storage/game-core';
import { Dialog } from './ui';
import { personalities } from './parkUi';

export function downloadJson(name: string, json: string) {
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' })),
    link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function SaveControls({
  writable,
  read,
  newGame,
  exportSave,
  exportLegacySave,
  firstStart = false,
}: {
  writable: boolean;
  firstStart?: boolean;
  read: (file: File) => void;
  newGame: (personality: NeighborPersonality, seed?: number) => void;
  exportSave?: () => void;
  exportLegacySave?: () => void;
}) {
  const [creating, setCreating] = useState(false),
    [seed, setSeed] = useState(''),
    [personality, setPersonality] = useState<NeighborPersonality>('reciprocal'),
    [error, setError] = useState('');
  function start() {
    const n = seed === '' ? undefined : Number(seed);
    if (
      n !== undefined &&
      (!/^\d+$/.test(seed) || !Number.isSafeInteger(n) || n < 0 || n > 0xffffffff)
    ) {
      setError('Seed 须为 0 至 4294967295 的整数');
      return;
    }
    setCreating(false);
    newGame(personality, n);
  }
  return (
    <>
      <div className="form-line">
        {exportSave && <button onClick={exportSave}>导出 JSON 存档</button>}
        {exportLegacySave && (
          <button type="button" onClick={exportLegacySave}>
            导出 v1 旧存档 JSON
          </button>
        )}
        {writable && (
          <>
            <label className="file-input">
              导入 JSON 存档
              <input
                type="file"
                accept=".json,application/json"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) read(file);
                  e.target.value = '';
                }}
              />
            </label>
            {firstStart && (
              <button className="primary" onClick={() => newGame('reciprocal')}>
                快速开局
              </button>
            )}
            <button onClick={() => setCreating(true)}>
              {firstStart ? '指定 Seed 的课程实验' : '新开一局'}
            </button>
          </>
        )}
      </div>
      {writable && creating && (
        <Dialog title="新开一局" close={() => setCreating(false)}>
          <p>
            {firstStart
              ? '选择对手并填写课程 Seed，可复现相同开局。'
              : '确认后会替换当前园区存档。'}
          </p>
          <div className="form-line">
            <label>
              B 仓对手{' '}
              <select
                value={personality}
                onChange={(e) => setPersonality(e.target.value as NeighborPersonality)}
              >
                {Object.entries(personalities).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Seed{' '}
              <input
                inputMode="numeric"
                value={seed}
                placeholder="留空随机"
                onChange={(e) => setSeed(e.target.value)}
              />
            </label>
          </div>
          {error && <p role="alert">{error}</p>}
          <button className="primary" onClick={start}>
            确认开业
          </button>
        </Dialog>
      )}
    </>
  );
}
