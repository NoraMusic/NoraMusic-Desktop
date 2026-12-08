import { useState, type CSSProperties, type ReactNode } from 'react';
import type { HomeActionDTO, HomeNodeDTO, TrackSummary } from '../../shared';
import { usePlayerSnapshot } from '../client';
import { useUI } from '../state/UIContext';
import { ChevRightIcon, MoreIcon, formatDurationMs } from './Icons';
import { PlaylistCard } from './PlaylistCard';

type RunAction = (action: HomeActionDTO) => void;
type RenderFeed = (node: Extract<HomeNodeDTO, { type: 'feed' }>) => ReactNode;
type NodeProps = { node: HomeNodeDTO; run: RunAction; activeTrackId?: string; renderFeed?: RenderFeed };

export function HomeContent({ nodes, run, renderFeed }: { nodes: HomeNodeDTO[]; run: RunAction; renderFeed?: RenderFeed }) {
  const activeTrackId = usePlayerSnapshot().track?.id;
  return <HomeNodes nodes={nodes} run={run} activeTrackId={activeTrackId} renderFeed={renderFeed} />;
}

function HomeNodes({ nodes, ...props }: Omit<NodeProps, 'node'> & { nodes: HomeNodeDTO[] }) {
  return nodes.map((node) => <HomeNode key={node.id} node={node} {...props} />);
}

function HomeNode({ node, ...props }: NodeProps) {
  const { run, activeTrackId, renderFeed } = props;
  switch (node.type) {
    case 'group':
      return <HomeGroup node={node} {...props} />;
    case 'section':
      return (
        <section className="home-section">
          {(node.title || node.link) && (
            <div className="sec-head">
              {node.title && <h3 className="h2">{node.title}</h3>}
              {node.link && <button type="button" className="text-link" onClick={() => run(node.link!.action)}>
                {node.link.label}<ChevRightIcon size={12} />
              </button>}
            </div>
          )}
          {node.subtitle && <p className="home-text home-tone-muted">{node.subtitle}</p>}
          <HomeNodes nodes={node.children} {...props} />
        </section>
      );
    case 'text':
      return <p className={`home-text home-size-${node.size} home-tone-${node.tone}`}>{node.text}</p>;
    case 'spacer':
      return <div className={`home-spacer home-size-${node.size}`} aria-hidden="true" />;
    case 'image': {
      const image = <img className={`home-image home-image-${node.ratio}`} src={node.artwork.url} alt={node.alt} loading="lazy" />;
      return node.action ? (
        <button type="button" className="home-image-button" onClick={() => run(node.action!)}>{image}</button>
      ) : image;
    }
    case 'track':
      return <HomeTrack track={node.track} card={node.style === 'card'} active={activeTrackId === node.track.id} run={run} />;
    case 'playlist': {
      const { playlist } = node;
      if (node.style === 'cover') return <PlaylistCard playlist={playlist} />;
      const open = () => run({ type: 'openPlaylist', playlistId: playlist.id });
      if (node.style === 'feature') return (
        <button type="button" className="ed-card home-feature" onClick={open}>
          <img src={playlist.artwork.url} alt="" loading="lazy" />
          <span className="ed-footer-blur" />
          <span className="ed-footer">
            <span className="home-feature-text">
              <span className="ed-card-title">{playlist.name}</span>
              {playlist.subtitle && <span className="ed-caption">{playlist.subtitle}</span>}
            </span>
          </span>
        </button>
      );
      return (
        <button type="button" className="rank-card home-rank" onClick={open}>
          <div className="rank-art">
            <img src={playlist.artwork.url} alt="" loading="lazy" />
            <span>{playlist.name}</span>
          </div>
          {node.previewTracks.length > 0 && <ol className="rank-lines home-preview-list">
            {node.previewTracks.map(({ id, title, artistText }, index) => (
              <li className="rank-line" key={id}><strong>{index + 1}</strong> · {title}{artistText && ` — ${artistText}`}</li>
            ))}
          </ol>}
        </button>
      );
    }
    case 'feed':
      return renderFeed?.(node) ?? null;
    case 'choices': {
      const shortcuts = node.options.slice(0, node.shortcuts);
      const inShortcuts = shortcuts.some(({ id }) => id === node.selected);
      const groups = new Map<string, typeof node.options>();
      for (const option of node.options) {
        const key = option.group ?? '';
        const group = groups.get(key) ?? [];
        group.push(option);
        groups.set(key, group);
      }
      return (
        <div className="chips" role="group" aria-label={node.label}>
          {shortcuts.map((option) => (
            <button key={option.id} type="button" className={`chip ${option.id === node.selected ? 'active' : ''}`}
              aria-pressed={option.id === node.selected} onClick={() => run(option.action)}>
              {option.label}
            </button>
          ))}
          {node.options.length > shortcuts.length && (
            <select className="chip discover-filter-select" aria-label={`更多选项 · ${node.label}`}
              value={inShortcuts ? '' : node.selected} onChange={(event) => {
                const option = node.options.find(({ id }) => id === event.target.value);
                if (option) run(option.action);
              }}>
              <option value="" disabled>更多选项</option>
              {[...groups].map(([group, options]) => {
                const entries = options.map(({ id, label }) => <option key={id} value={id}>{label}</option>);
                return group ? <optgroup key={group} label={group}>{entries}</optgroup> : entries;
              })}
            </select>
          )}
        </div>
      );
    }
    case 'button':
      return <button type="button" className="btn home-button" onClick={() => run(node.action)}>{node.label}</button>;
  }
}

function HomeGroup({ node, ...props }: Omit<NodeProps, 'node'> & { node: Extract<HomeNodeDTO, { type: 'group' }> }) {
  const [selection, setSelection] = useState('');
  const options = node.filter?.options ?? [];
  const option = options.find(({ id }) => id === selection) ?? options[0];
  const visible = option ? new Set(option.show) : undefined;
  return (
    <div className="home-group">
      {node.filter && <div className="chips">
        <select className="chip discover-filter-select" aria-label={node.filter.label} value={option?.id ?? ''}
          onChange={(event) => setSelection(event.target.value)}>
          {options.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </div>}
      <div className={`home-layout home-layout-${node.layout}`}
        style={{ '--home-columns': node.columns ?? 4 } as CSSProperties}>
        <HomeNodes nodes={node.children.filter(({ id }) => !visible || visible.has(id))} {...props} />
      </div>
    </div>
  );
}

function HomeTrack({ track, card, active, run }: { track: TrackSummary; card: boolean; active: boolean; run: RunAction }) {
  const ui = useUI();
  return (
    <div className={`home-track ${card ? 'cover-card' : 'qs-row'} ${active ? 'active' : ''}`}
      onContextMenu={(event) => ui.openTrackContextMenu(event, track)}>
      <button type="button" className={card ? 'home-track-card' : 'home-track-row'}
        onClick={() => run({ type: 'playTrack', key: track.key })} aria-label={`播放「${track.title}」`}>
        <span className={card ? 'sq-art' : 't-thumb-sm'}>
          <img className="img-fill" src={track.artwork.url} alt="" loading="lazy" />
        </span>
        <span className="home-track-text">
          <span className="ellipsis qs-title">{track.title}</span>
          <span className="ellipsis home-tone-muted">{track.artistText}</span>
        </span>
        {!card && <span className="mono home-tone-muted">{formatDurationMs(track.durationMs)}</span>}
      </button>
      <button type="button" className="ic-btn home-track-more" onClick={(event) => ui.openTrackContextMenu(event, track)}
        title="更多操作" aria-label={`更多操作：${track.title}`}>
        <MoreIcon size={14} />
      </button>
    </div>
  );
}
