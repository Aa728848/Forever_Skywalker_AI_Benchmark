export interface Plugin {
  readonly id: string;
  setup(): void;
  teardown(): void;
}

export class SwitchError extends Error {
  readonly from: string;
  readonly to: string;
  constructor(from: string, to: string, cause: unknown) {
    super('插件切换失败：' + from + ' → ' + to + '（' + String(cause) + '）');
    this.name = 'SwitchError';
    this.from = from;
    this.to = to;
  }
}

export class PluginHost {
  #active: Plugin;
  readonly #released: string[] = [];

  constructor(initial: Plugin) {
    initial.setup();
    this.#active = initial;
  }

  get active(): string {
    return this.#active.id;
  }

  get released(): readonly string[] {
    return [...this.#released];
  }

  switchTo(next: Plugin): Promise<void> {
    if (next.id === this.#active.id) return Promise.resolve();
    const previous = this.#active;
    this.#released.push(previous.id);
    previous.teardown();
    next.setup();
    this.#active = next;
    return Promise.resolve();
  }
}
