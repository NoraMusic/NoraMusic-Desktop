import React from 'react';
import {
  useDesktopClient,
  usePlayerSnapshot,
  useQueueSnapshot,
} from '../client';
import { useUI } from '../state/UIContext';
import { CloseIcon, formatDurationMs, MoreIcon, PlayIcon } from './Icons';

export const QueueDrawer: React.FC = () => {
  const client = useDesktopClient();
  const player = usePlayerSnapshot();
  const queue = useQueueSnapshot();
  const ui = useUI();

  const isPlaying = player.status === 'playing';
  const totalCount = (queue.current ? 1 : 0) + queue.upcoming.length;

  const handleMoveTop = async (e: React.MouseEvent, queueItemId: string) => {
    e.stopPropagation();
    const res = await client.queue.moveToTop({
      queueItemId,
      queueRevision: queue.revision,
    });
    if (!res.ok) ui.showToast(res.error.message);
    else ui.showToast('已置顶到下一首播放');
  };

  const handleRemove = async (e: React.MouseEvent, queueItemId: string) => {
    e.stopPropagation();
    const res = await client.queue.remove({
      queueItemId,
      queueRevision: queue.revision,
    });
    if (!res.ok) ui.showToast(res.error.message);
  };

  return (
    <aside
      id="queue-drawer"
      className={`queue-drawer lg-surface ${ui.queueOpen ? '' : 'hidden'} ${ui.fullPlay ? 'on-fullplay' : ''}`}
      aria-label="待播清单"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="q-header">
        <div className="q-header-l">
          <span className="q-header-title">待播清单</span>
          <span className="q-header-count mono">{totalCount} 首</span>
        </div>
        <div className="q-header-r">
          {queue.upcoming.length > 0 && (
            <button
              type="button"
              className="q-clear-btn"
              onClick={() => ui.openModal({ kind: 'confirmClearQueue' })}
            >
              清空
            </button>
          )}
          <button
            type="button"
            className="ic-btn"
            style={{ width: 28, height: 28 }}
            onClick={() => ui.setQueueOpen(false)}
            aria-label="关闭待播清单"
          >
            <CloseIcon size={14} />
          </button>
        </div>
      </div>

      <div className="q-list">
        {queue.current && (
          <div
            className="q-row playing"
            role="button"
            tabIndex={0}
            onClick={() => void client.player.togglePlay()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void client.player.togglePlay();
            }}
            onContextMenu={(e) => ui.openTrackContextMenu(e, queue.current!.track)}
          >
            <div className="q-thumb">
              <img className="img-fill" src={queue.current.track.artwork.url} alt="" />
              <div className={`q-eq-mask ${isPlaying ? '' : 'paused'}`} aria-hidden="true">
                <span className="q-eq-bar" />
                <span className="q-eq-bar" />
                <span className="q-eq-bar" />
              </div>
            </div>
            <div className="q-meta">
              <div className="q-title ellipsis">{queue.current.track.title}</div>
              <div className="q-sub ellipsis">{queue.current.track.artistText}</div>
            </div>
            <div className="q-right">
              <span className="q-dur mono">{formatDurationMs(queue.current.track.durationMs)}</span>
              <div className="q-row-acts">
                <button
                  type="button"
                  className="q-act-btn"
                  onClick={(e) => ui.openTrackContextMenu(e, queue.current!.track)}
                  title="更多操作"
                  aria-label={`更多操作：${queue.current.track.title}`}
                >
                  <MoreIcon size={13} />
                </button>
              </div>
            </div>
          </div>
        )}

        {queue.upcoming.length > 0 ? (
          queue.upcoming.map((item, idx) => (
            <div
              key={item.queueItemId}
              className="q-row"
              role="button"
              tabIndex={0}
              onClick={() => void client.player.playTrack({ key: item.track.key })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void client.player.playTrack({ key: item.track.key });
              }}
              onContextMenu={(e) => ui.openTrackContextMenu(e, item.track)}
            >
              <div className="q-thumb">
                <img className="img-fill" src={item.track.artwork.url} alt="" loading="lazy" />
                <span className="q-thumb-play" aria-hidden="true">
                  <PlayIcon size={13} />
                </span>
              </div>
              <div className="q-meta">
                <div className="q-title ellipsis">{item.track.title}</div>
                <div className="q-sub ellipsis">{item.track.artistText}</div>
              </div>
              <div className="q-right">
                <span className="q-dur mono">{formatDurationMs(item.track.durationMs)}</span>
                <div className="q-row-acts">
                  {idx > 0 && (
                    <button
                      type="button"
                      className="q-act-btn"
                      onClick={(e) => void handleMoveTop(e, item.queueItemId)}
                      title="置顶到下一首"
                      aria-label={`将 ${item.track.title} 置顶到下一首`}
                    >
                      <svg
                        width="13"
                        height="13"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M12 19V5" />
                        <path d="M5 12l7-7 7 7" />
                      </svg>
                    </button>
                  )}
                  <button
                    type="button"
                    className="q-act-btn"
                    onClick={(e) => ui.openTrackContextMenu(e, item.track)}
                    title="更多操作"
                    aria-label={`更多操作：${item.track.title}`}
                  >
                    <MoreIcon size={13} />
                  </button>
                  <button
                    type="button"
                    className="q-act-btn del"
                    onClick={(e) => void handleRemove(e, item.queueItemId)}
                    title="移出队列"
                    aria-label={`将 ${item.track.title} 移出队列`}
                  >
                    <CloseIcon size={12} />
                  </button>
                </div>
              </div>
            </div>
          ))
        ) : (
          <div className="q-empty">
            <span>接下来暂无待播曲目</span>
            <button
              type="button"
              className="btn"
              onClick={async () => {
                const result = await client.queue.refillRecommended();
                if (!result.ok) ui.showToast(result.error.message);
                else if (!result.data.upcoming.length) ui.showToast('本地曲库暂无可添加的曲目');
                else ui.showToast(`待播清单已有 ${result.data.upcoming.length} 首曲目`);
              }}
            >
              从本地曲库补充
            </button>
          </div>
        )}
      </div>
    </aside>
  );
};
