import React, { useEffect, useState } from 'react';
import type { PluginDTO } from '../../shared';
import { PluginTypeIcon } from './Icons';

export interface CatalogSourceVisual {
  label: string;
  glyph: string;
  color: string;
  icon?: string;
}

const PLATFORM_VISUALS: Record<string, Omit<CatalogSourceVisual, 'icon'>> = {
  wy: { label: '网易', glyph: '网', color: '#EC4141' },
  tx: { label: 'QQ', glyph: 'Q', color: '#31C27C' },
  kg: { label: '酷狗', glyph: '酷', color: '#2E6BE6' },
  kw: { label: '酷我', glyph: '我', color: '#F5B800' },
  mg: { label: '咪咕', glyph: '咪', color: '#E60026' },
  qs: { label: '汽水', glyph: '汽', color: '#00D1B2' },
};

export function getCatalogSourceVisual(
  plugin?: Pick<PluginDTO, 'name' | 'short' | 'platforms' | 'icon'>
): CatalogSourceVisual {
  if (!plugin) {
    return { label: '无曲库', glyph: '乐', color: 'var(--text-3)' };
  }
  const primaryPlatform = plugin.platforms?.length === 1 ? plugin.platforms[0] : undefined;
  if (primaryPlatform && PLATFORM_VISUALS[primaryPlatform]) {
    return { ...PLATFORM_VISUALS[primaryPlatform], ...(plugin.icon ? { icon: plugin.icon } : {}) };
  }
  const label = (plugin.short || plugin.name).trim();
  const glyph = Array.from(label)[0] || '乐';
  return { label, glyph, color: 'var(--accent-vivid)', ...(plugin.icon ? { icon: plugin.icon } : {}) };
}

export const CatalogSourceLogo: React.FC<{
  visual: CatalogSourceVisual;
  size?: number;
}> = ({ visual, size = 18 }) => {
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setBroken(false);
  }, [visual.icon]);

  if (visual.icon && !broken) {
    return (
      <img
        className="cat-src-logo-img"
        src={visual.icon}
        alt=""
        aria-hidden="true"
        width={size}
        height={size}
        style={{ width: size, height: size }}
        onError={() => setBroken(true)}
      />
    );
  }

  return (
    <span
      className="cat-src-logo"
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        background: visual.color,
        fontSize: Math.max(9, Math.round(size * 0.52)),
      }}
    >
      {visual.glyph}
    </span>
  );
};

export const PluginIcon: React.FC<{
  plugin: Pick<PluginDTO, 'kind' | 'icon'>;
  size?: number;
}> = ({ plugin, size = 18 }) => {
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setBroken(false);
  }, [plugin.icon]);

  const showCustom = Boolean(plugin.icon && !broken);

  return (
    <div className={`p-icon ${plugin.kind}${showCustom ? ' has-custom-icon' : ''}`}>
      {showCustom ? (
        <img
          className="p-icon-img"
          src={plugin.icon}
          loading="lazy"
          alt=""
          aria-hidden="true"
          onError={() => setBroken(true)}
        />
      ) : (
        <PluginTypeIcon kind={plugin.kind} size={size} />
      )}
    </div>
  );
};
