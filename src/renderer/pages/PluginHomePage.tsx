import type { ReactNode } from 'react';
import type { PluginDTO } from '../../shared';
import { PluginCustomView } from '../components/PluginCustomView';

/**
 * Single plugin homepage rendering standard: Custom UI Mode (`manifest.ui.home`) only.
 * Declarative HomeContent / HomeNode rendering has been removed per AGENTS.md.
 */
export function PluginHomePage({ catalogs, source, sourcePicker }: {
  catalogs: PluginDTO[];
  source: string;
  sourcePicker?: ReactNode;
}) {
  const selected = catalogs.find(({ id }) => id === source) ?? catalogs[0];

  if (!selected) {
    return <div className="plug-empty">当前没有已启用的曲库插件</div>;
  }

  if (!selected.customUi) {
    return (
      <>
        {sourcePicker && <div className="page-header"><h1 className="h1">{selected.short || selected.name}</h1>{sourcePicker}</div>}
        <div className="plug-empty">
          <strong>{selected.name} 未提供自定义主页 UI</strong>
          <div>请升级到包含 <code>ui/index.html</code>（<code>manifest.ui.home</code>）的最新版本插件。</div>
        </div>
      </>
    );
  }

  return <PluginCustomView key={`ui:${selected.id}:${selected.artifactSha256}`} plugin={selected} />;
}
