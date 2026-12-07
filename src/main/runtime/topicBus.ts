import type { TopicListener, TopicName, TopicPayloadMap } from '../../shared';

/**
 * Main-process event bus.
 *
 * The renderer receives projected snapshots through preload. The bus keeps
 * subscribers isolated so a faulty window listener cannot stop other windows
 * from receiving state updates.
 */
export class TopicBus {
  private listeners = new Map<TopicName, Set<TopicListener<TopicName>>>();

  subscribe<K extends TopicName>(topic: K, listener: TopicListener<K>): () => void {
    let listeners = this.listeners.get(topic);
    if (!listeners) {
      listeners = new Set();
      this.listeners.set(topic, listeners);
    }

    listeners.add(listener as TopicListener<TopicName>);
    return () => {
      listeners?.delete(listener as TopicListener<TopicName>);
      if (listeners?.size === 0) this.listeners.delete(topic);
    };
  }

  publish<K extends TopicName>(topic: K, payload: TopicPayloadMap[K]): void {
    const listeners = this.listeners.get(topic);
    if (!listeners) return;

    for (const listener of [...listeners]) {
      try {
        (listener as TopicListener<K>)(payload);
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
