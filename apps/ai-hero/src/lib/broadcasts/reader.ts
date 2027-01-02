import type {
	Broadcast,
	BroadcastPage,
	BroadcastQuery,
	BroadcastResults,
	BroadcastSummary,
	BroadcastVersion,
	VersionSummary,
} from './schema'

export type ListWindow = Omit<BroadcastQuery, 'cursor'> & {
	/** Exclusive. Order by updatedAt DESC, id DESC (binary). */
	before?: Pick<BroadcastSummary, 'updatedAt' | 'id'>
}

/** Missing records return null. Storage errors must reject. */
export interface BroadcastStore {
	list(query: ListWindow): Promise<BroadcastSummary[]>
	get(id: string): Promise<Broadcast | null>
	versions(id: string): Promise<VersionSummary[] | null>
	version(id: string, version: number): Promise<BroadcastVersion | null>
	results(id: string): Promise<BroadcastResults | null>
}

export interface BroadcastReader extends Omit<BroadcastStore, 'list'> {
	list(query: BroadcastQuery): Promise<BroadcastPage>
}
