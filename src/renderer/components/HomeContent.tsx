import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { HomeActionDTO, HomeNodeDTO, TrackSummary } from '../../shared';
import { usePlayerSnapshot } from '../client';
import { useUI } from '../state/UIContext';
import { ChevDownIcon, ChevRightIcon, MoreIcon, formatDurationMs } from './Icons';
import { PlaylistCard } from './PlaylistCard';

type RunAction = (action: HomeActionDTO) => void;
type RenderFeed = (node: Extract<HomeNodeDTO, { type: 'feed' }>) => ReactNode;
type NodeProps = { node: HomeNodeDTO; run: RunAction; activeTrackId?: string; renderFeed?: RenderFeed; sourceLabel?: string };

export function HomeContent({ nodes, run, renderFeed, sourceLabel }: { nodes: HomeNodeDTO[]; run: RunAction; renderFeed?: RenderFeed; sourceLabel?: string }) {
  const activeTrackId = usePlayerSnapshot().track?.id;
  return <HomeNodes nodes={nodes} run={run} activeTrackId={activeTrackId} renderFeed={renderFeed} sourceLabel={sourceLabel} />;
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
      const image = <img
        className={`home-image home-image-${node.ratio}${node.shape === 'circle' ? ' home-image-circle' : ''}`}
        src={node.artwork.url} alt={node.alt} loading="lazy"
      />;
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
      return <HomeChoices node={node} run={run} sourceLabel={props.sourceLabel} />;
    }
    case 'button':
      return <button type="button" className="btn home-button" onClick={() => run(node.action)}>{node.label}</button>;
  }
}

const LABELED_FILTER_IDS = new Set(['artist-regions', 'artist-types', 'album-filters', 'album-sorts']);

function HomeNavTabs({ node, run, sourceLabel }: { node: Extract<HomeNodeDTO, { type: 'choices' }>; run: RunAction; sourceLabel?: string }) {
  const tabsRef = useRef<HTMLDivElement>(null);
  const [indicator, setIndicator] = useState<{ left: number; width: number; ready: boolean }>({ left: 0, width: 0, ready: false });
  const shortcuts = node.options.slice(0, node.shortcuts);

  useLayoutEffect(() => {
    const update = () => {
      const wrap = tabsRef.current;
      if (!wrap) return;
      const activeEl = wrap.querySelector<HTMLButtonElement>('.home-nav-tab.active');
      if (!activeEl) return;
      const pillWidth = Math.min(24, Math.max(18, Math.round(activeEl.offsetWidth * 0.42)));
      const left = activeEl.offsetLeft + (activeEl.offsetWidth - pillWidth) / 2;
      setIndicator((prev) => ({ left, width: pillWidth, ready: prev.ready || true }));
    };
    update();
    if (typeof ResizeObserver === 'undefined' || !tabsRef.current) return;
    const ro = new ResizeObserver(update);
    ro.observe(tabsRef.current);
    return () => ro.disconnect();
  }, [node.selected, shortcuts.length]);

  return (
    <div className="home-nav-bar">
      <div className="home-nav-tabs" ref={tabsRef} role="tablist" aria-label={node.label}>
        {shortcuts.map((option) => (
          <button
            key={option.id}
            type="button"
            role="tab"
            aria-selected={option.id === node.selected}
            className={`home-nav-tab ${option.id === node.selected ? 'active' : ''}`}
            onClick={() => run(option.action)}
          >
            {option.label}
          </button>
        ))}
        {indicator.width > 0 && (
          <span
            className={`home-nav-indicator${indicator.ready ? ' animated' : ''}`}
            aria-hidden="true"
            style={{ width: indicator.width, transform: `translateX(${indicator.left}px)` }}
          />
        )}
      </div>
      {sourceLabel && (
        <span className="home-source-pill" title={`当前插件：${sourceLabel}`}>
          <span className="home-source-dot" aria-hidden="true" />
          <span>当前插件：{sourceLabel}</span>
        </span>
      )}
    </div>
  );
}

function HomeChoices({ node, run, sourceLabel }: { node: Extract<HomeNodeDTO, { type: 'choices' }>; run: RunAction; sourceLabel?: string }) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const popoverWrapRef = useRef<HTMLDivElement>(null);
  const isNavTabs = node.id === 'home-tabs';
  const isLabeledFilter = LABELED_FILTER_IDS.has(node.id);
  const shortcuts = node.options.slice(0, node.shortcuts);
  const overflow = node.options.slice(node.shortcuts);
  const activeOverflow = overflow.find(({ id }) => id === node.selected);

  useEffect(() => {
    if (!popoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (popoverWrapRef.current && !popoverWrapRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopoverOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [popoverOpen]);

  if (node.id === 'artist-initials') {
    return (
      <div className="home-alpha-bar" role="group" aria-label={node.label}>
        {node.options.map((option) => (
          <button
            key={option.id}
            type="button"
            className={`home-alpha-btn ${node.selected === option.id ? 'active' : ''}`}
            aria-pressed={node.selected === option.id}
            onClick={() => run(option.action)}
          >
            {option.label}
          </button>
        ))}
      </div>
    );
  }

  if (isNavTabs) {
    return <HomeNavTabs node={node} run={run} sourceLabel={sourceLabel} />;
  }

  const groupedOptions = overflow.length > 0 ? (() => {
    const groups = new Map<string, typeof node.options>();
    for (const option of node.options) {
      if (option.id === 'all') continue;
      const key = option.group?.trim() || '其他';
      const bucket = groups.get(key) ?? [];
      bucket.push(option);
      groups.set(key, bucket);
    }
    return [...groups.entries()];
  })() : [];

  const pills = (
    <div className="home-choices-wrap" ref={popoverWrapRef}>
      <div className="pl-genre-pills" role="group" aria-label={node.label}>
        {overflow.length > 0 && (
          <button
            type="button"
            className={`pl-genre-pill home-cat-trigger ${activeOverflow || popoverOpen ? 'active' : ''}`}
            aria-label={`更多选项 · ${node.label}`}
            aria-expanded={popoverOpen}
            onClick={() => setPopoverOpen((prev) => !prev)}
          >
            <span>{activeOverflow ? activeOverflow.label : '全部分类'}</span>
            <ChevDownIcon size={11} />
          </button>
        )}
        {shortcuts.map((option) => (
          <button
            key={option.id}
            type="button"
            aria-pressed={option.id === node.selected}
            className={`pl-genre-pill ${option.id === node.selected ? 'active' : ''}`}
            onClick={() => {
              setPopoverOpen(false);
              run(option.action);
            }}
          >
            {option.label}
          </button>
        ))}
      </div>

      {popoverOpen && groupedOptions.length > 0 && (
        <div className="home-cat-popover lg-surface" role="dialog" aria-label={node.label}>
          {node.options[0]?.id === 'all' && (
            <div className="home-cat-popover-head">
              <button
                type="button"
                className={`home-cat-tag ${node.selected === 'all' ? 'active' : ''}`}
                onClick={() => {
                  setPopoverOpen(false);
                  run(node.options[0].action);
                }}
              >
                {node.options[0].label}
              </button>
            </div>
          )}
          <div className="home-cat-popover-body">
            {groupedOptions.map(([groupName, items]) => (
              <div key={groupName} className="home-cat-group">
                <span className="home-cat-group-name">{groupName}</span>
                <div className="home-cat-tags">
                  {items.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      className={`home-cat-tag ${node.selected === option.id ? 'active' : ''}`}
                      aria-pressed={node.selected === option.id}
                      onClick={() => {
                        setPopoverOpen(false);
                        run(option.action);
                      }}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  if (isLabeledFilter) {
    return (
      <div className="home-filter-row">
        <span className="home-filter-label">{node.label}</span>
        {pills}
      </div>
    );
  }

  return pills;
}

function HomeGroup({ node, ...props }: Omit<NodeProps, 'node'> & { node: Extract<HomeNodeDTO, { type: 'group' }> }) {
  const [selection, setSelection] = useState('');
  const options = node.filter?.options ?? [];
  const option = options.find(({ id }) => id === selection) ?? options[0];
  const visible = option ? new Set(option.show) : undefined;
  return (
    <div className={`home-group${node.presentation ? ` home-group-${node.presentation}` : ''}`}>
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
