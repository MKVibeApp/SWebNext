export const categories = ["Image", "Sound", "Games", "Applications"] as const;

export interface Spot {
  posterKey?: string | null;
  spotterId?: string | null;
  messageId: string;
  title: string;
  poster: string;
  category: number;
  subcategories: string[];
  tag: string;
  size: string;
  postedAt: string;
  verification: "signature" | "hashcash" | "legacy";
  genre?: string;
  commentCount?: number;
  favorite?: boolean;
  read?: boolean;
  downloaded?: boolean;
  downloadedAt?: string | null;
  isNew?: boolean;
}
export interface SpotDetails {
  title: string;
  description: string;
  website: string;
  image: { segments: string[]; url: string };
  nzbSegments?: string[];
  previousMessageIds: string[];
  verified: boolean;
}
export interface CommentHeader {
  messageId: string;
  spotId: string;
  postedAt: string;
  rating: number;
}
export interface SpotComment {
  messageId: string;
  poster: string;
  body: string;
  postedAt: string;
  rating: number;
}
export interface CommentPage {
  items: SpotComment[];
  total: number;
  nextOffset: number | null;
  indexed: boolean;
}
export interface SpotContentProvider {
  details(id: string): Promise<SpotDetails>;
  cachedImage?(
    id: string,
  ): Promise<{ data: Buffer; contentType: string } | null>;
  image(id: string): Promise<{ data: Buffer; contentType: string } | null>;
  comments(id: string, offset: number): Promise<CommentPage>;
  nzb?(id: string): Promise<Buffer>;
  close(): void;
}

export type SpotSort =
  "title" | "comments" | "genre" | "poster" | "date" | "size" | "downloaded";
export interface SyncStatus {
  status: "active" | "waiting" | "error" | "unconfigured" | "offline";
  phase: "spots" | "comments" | "reports" | null;
  lastBatch: string | null;
  heartbeat: string | null;
}
export interface SpotQuery {
  classic?: string;
  indexedAfter?: string;
  indexedBefore?: string;
  userId?: number;
  sort?: SpotSort;
  direction?: "asc" | "desc";
  poster?: string;
  genre?: string;
  from?: string;
  until?: string;
  minSize?: string;
  maxSize?: string;
  minComments?: number;
  state?: "all" | "favorites" | "unread" | "read" | "downloaded" | "new";
  q?: string;
  category?: number;
  subcategories?: string[];
  limit: number;
  offset: number;
}
export interface SpotPage {
  items: Spot[];
  total: number;
  limit: number;
  offset: number;
}
export interface RetrievalState {
  group: string;
  lastArticle: string;
  updatedAt: string;
}
export interface SpotRepository {
  health(): Promise<void>;
  list(query: SpotQuery): Promise<SpotPage>;
  get(messageId: string): Promise<Spot | null>;
  states(): Promise<RetrievalState[]>;
  syncStatus?(): Promise<SyncStatus>;
  setSpotsDownloaded?(userId: number, ids: string[]): Promise<void>;
  setSpotState?(
    userId: number,
    messageId: string,
    state: { favorite?: boolean; read?: boolean; downloaded?: boolean },
  ): Promise<void>;
  retrievalSince(fallback: string): Promise<string>;
  setRetrievalSince(since: string): Promise<void>;
}

export interface UnreadCounts {
  total: number;
  categories: Record<string, number>;
  types: Record<string, number>;
}
