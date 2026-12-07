import React from 'react';
import { useUI } from '../state/UIContext';
import { CheckIcon } from './Icons';

export const GlassSelectMenu: React.FC = () => {
  const ui = useUI();
  const menu = ui.selectMenu;
  if (!menu) return null;

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const left = Math.max(10, Math.min(menu.x, vw - menu.width - 12));

  return (
    <div
      id="select-menu"
      className="glass-menu lg-surface"
      role="listbox"
      style={{ left, top: menu.y, minWidth: menu.width }}
      onClick={(e) => e.stopPropagation()}
    >
      {menu.items.map((item) => {
        const selected = item.value === menu.selectedValue;
        return (
          <button
            key={item.value}
            type="button"
            role="option"
            aria-selected={selected}
            className={`ctx-item ${selected ? 'selected' : ''}`}
            onClick={() => {
              menu.onSelect(item.value);
              ui.closeFloatingMenus(true);
            }}
          >
            <span style={{ flex: 1, minWidth: 0 }} className="ellipsis">
              {item.label}
            </span>
            {item.sub && (
              <span style={{ fontSize: 11, color: 'var(--text-3)', marginLeft: 8 }}>
                {item.sub}
              </span>
            )}
            {selected && <CheckIcon size={13} />}
          </button>
        );
      })}
    </div>
  );
};
