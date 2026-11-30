import { z } from 'zod';
import { HISTORY_BATCHES } from './history.ts';
import { MindError } from './model.ts';
import { token, type Disk } from './store.ts';
import { batchesSchema } from './suggestions.ts';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const edge = z.object({
  before: hash,
  after: hash,
  slot: z.number().int().min(0).max(HISTORY_BATCHES),
  redo: z.boolean(),
  reviews: hash.optional(),
});
const reviewsSchema = z.object({ primary: batchesSchema, deferred: batchesSchema });
type StructureReviews = z.infer<typeof reviewsSchema>;
export type StructureHistoryFile =
  'structure-history' | `structure-image-${number}-${'before' | 'after' | 'reviews'}`;

/** The pre-adoption manuscript can contain a BOM, CRLF or unknown top-level fields.
 * A tree patch restores its nodes, while these bounded side files preserve the actual bytes. */
export class StructureHistory {
  constructor(
    private disk: Disk,
    private session: string,
    private pathFor: (kind: StructureHistoryFile) => Promise<string> | string,
  ) {}
  private async index() {
    const path = await this.pathFor('structure-history');
    const raw = await this.disk.read(path);
    try {
      return {
        path,
        raw,
        edges: raw === undefined ? [] : z.array(edge).max(HISTORY_BATCHES).parse(JSON.parse(raw)),
      };
    } catch {
      throw new MindError('HISTORY_CONFLICT', '结构采用的历史记录损坏，请核对工作区备份。');
    }
  }
  private async image(slot: number, kind: 'before' | 'after' | 'reviews') {
    const path = await this.pathFor(`structure-image-${slot}-${kind}`);
    return { path, raw: await this.disk.read(path) };
  }
  async record(before: string, after: string, reviews: StructureReviews) {
    const { edges, raw, path } = await this.index();
    // A spare slot keeps every live image readable until the index replacement succeeds.
    const slots = new Set(edges.map((item) => item.slot));
    let slot = 0;
    while (slots.has(slot)) slot++;
    const image = await this.image(slot, 'before');
    const keep = edges.slice(1 - HISTORY_BATCHES);
    const payload = JSON.stringify(reviews);
    keep.push({
      before: token(before),
      after: token(after),
      slot,
      redo: false,
      reviews: token(payload),
    });
    // Claim the slot before writing its image. Concurrent stores can only win this compare-and-swap once.
    await this.disk.write(path, JSON.stringify(keep), raw, this.session);
    await this.disk.write(image.path, before, image.raw, this.session);
    const reviewImage = await this.image(slot, 'reviews');
    await this.disk.write(reviewImage.path, payload, reviewImage.raw, this.session);
  }
  async canRedo(current: string) {
    try {
      return (await this.index()).edges.some((e) => e.before === current && e.redo);
    } catch {
      // Opening the manuscript still works if its optional redo index is unavailable.
      return false;
    }
  }
  async restore(current: string, redo: boolean, reopen: boolean) {
    const { edges, path, raw } = await this.index();
    const sha = token(current);
    const item = edges.findLast((e) => (redo ? e.before === sha && e.redo : e.after === sha));
    if (!item) return;
    const image = await this.image(item.slot, redo ? 'after' : 'before');
    if (image.raw === undefined || token(image.raw) !== (redo ? item.after : item.before))
      throw new MindError('HISTORY_CONFLICT', '结构采用的原件校验失败，请保留现稿并核对备份。');
    let reviews: StructureReviews | undefined;
    if (reopen && !redo && item.reviews) {
      const saved = await this.image(item.slot, 'reviews');
      if (!saved.raw || token(saved.raw) !== item.reviews)
        throw new MindError(
          'HISTORY_CONFLICT',
          '采用时保存的待审组校验失败，请保留现稿并核对备份。',
        );
      reviews = reviewsSchema.parse(JSON.parse(saved.raw));
    }
    if (!redo) {
      const saved = await this.image(item.slot, 'after');
      if (saved.raw !== current)
        await this.disk.write(saved.path, current, saved.raw, this.session);
      if (!item.redo) {
        item.redo = true;
        await this.disk.write(path, JSON.stringify(edges), raw, this.session);
      }
    }
    return { text: image.raw, reviews };
  }
}
