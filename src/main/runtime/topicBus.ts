import type { TopicName } from '../../shared';
import type { HostTopicListener, HostTopicPayloadMap } from '../contracts/plugin';

/**
 * Main-process event bus.
 *
 * The renderer receives projected snapshots through preload. The bus keeps
 * subscribers isolated so a faulty window listener cannot stop other windows
 * from receiving state updates.
 */
export class TopicBus {
  private listeners = new Map<TopicName, Set<HostTopicListener<TopicName>>>();

  subscribe<K extends TopicName>(topic: K, listener: HostTopicListener<K>): () => void {
    let listeners = this.listeners.get(topic);
    if (!listeners) {
      listeners = new Set();
      this.listeners.set(topic, listeners);
    }

    listeners.add(listener as HostTopicListener<TopicName>);
    return () => {
      listeners?.delete(listener as HostTopicListener<TopicName>);
      if (listeners?.size === 0) this.listeners.delete(topic);
    };
  }

  publish<K extends TopicName>(topic: K, payload: HostTopicPayloadMap[K]): void {
    const listeners = this.listeners.get(topic);
    if (!listeners) return;

    for (const listener of [...listeners]) {
      try {
        (listener as HostTopicListener<K>)(payload);
      } catch {
        // A renderer subscription must never break the main-process publisher.
      }
    }
  }

  listenerCount(topic?: TopicName): number {
    if (topic) return this.listeners.get(topic)?.size ?? 0;
    return [...this.listeners.values()].reduce((total, listeners) => total + listeners.size, 0);
  }

  clear(): void {
    this.listeners.clear();
  }
}
