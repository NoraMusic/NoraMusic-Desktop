import React, { useLayoutEffect, useRef, useState } from 'react';
import { useUI } from '../state/UIContext';
import { CheckIcon } from './Icons';

export const GlassSelectMenu: React.FC = () => {
  const ui = useUI();
  const menu = ui.selectMenu;
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!menu) {
      setPos(null);
      return;
    }
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const el = menuRef.current;
    const measuredW = el ? el.offsetWidth : menu.width;
    const measuredH = el ? el.offsetHeight : 0;
    const left = Math.max(10, Math.min(menu.x, vw - measuredW - 12));
    const top =
      measuredH > 0 && menu.y + measuredH > vh - 12
        ? Math.max(10, vh - measuredH - 12)
        : menu.y;
    setPos({ left, top });
  }, [menu]);

  if (!menu) return null;

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const fallbackLeft = Math.max(10, Math.min(menu.x, vw - menu.width - 12));
  const left = pos ? pos.left : fallbackLeft;
  const top = pos ? pos.top : menu.y;

  return (
    <div
      ref={menuRef}
      id="select-menu"
      className="glass-menu lg-surface"
      role="listbox"
      style={{ left, top, minWidth: menu.width }}
      onClick={(e) => e.stopPropagation()}
    >
      {menu.items.map((item) => {
        const selected = item.value === menu.selectedValue;
        const subText = item.sub?.trim();
        const showSub = Boolean(subText && subText !== item.label.trim());
        return (
          <React.Fragment key={item.value}>
            {item.dividerBefore && <div className="ctx-sep" role="separator" />}
            <button
              type="button"
              role="option"
              aria-selected={selected}
              className={`ctx-item sel-item ${selected ? 'selected' : ''}`}
              onClick={() => {
                menu.onSelect(item.value);
                ui.closeFloatingMenus(true);
              }}
            >
              <span className="sel-item-l">
                {item.leading}
                <span className="sel-item-label ellipsis">{item.label}</span>
              </span>
              <span className="sel-item-r">
                {showSub && <span className="sel-item-sub">{subText}</span>}
                <span className="sel-item-check" aria-hidden="true">
                  {selected && <CheckIcon size={13} />}
                </span>
              </span>
            </button>
          </React.Fragment>
        );
      })}
    </div>
  );
};
