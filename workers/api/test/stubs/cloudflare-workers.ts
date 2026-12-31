/** Doublure de `cloudflare:workers` pour les tests en Node pur. */
export class DurableObject<E = unknown> {
  constructor(
    protected ctx: unknown,
    protected env: E,
  ) {}
}
