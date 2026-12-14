import type { TicketRecord, TicketStore } from './tickets';

/** An in-memory store for specs: the same port as Redis, with a clock-free map. */
export function memoryStore(): TicketStore & {
	readonly records: Map<string, TicketRecord>;
} {
	const records = new Map<string, TicketRecord>();
	return {
		records,
		get: async (ticketId) => records.get(ticketId),
		put: async (record) => {
			records.set(record.ticketId, record);
		},
	};
}
