import { boundedBytes, safeFetch } from "./network.js";
import type { EventReference } from "./publication.js";

interface Identity {
	did: string;
	didDoc: {
		id: string;
		service?: { id: string; type: string | string[]; serviceEndpoint: unknown }[] | undefined;
	};
}
interface ResolverOptions {
	resolveIdentity(did: string, signal: AbortSignal): Promise<Identity>;
	fetch?: typeof fetch;
	now?: () => number;
}
export function createEventRefResolver(options: ResolverOptions) {
	const fetcher = options.fetch ?? safeFetch;
	const now = options.now ?? Date.now;
	const cache = new Map<string, { value: EventReference; expires: number }>();
	const pending = new Map<string, Promise<EventReference | null>>();
	return async (uri: string): Promise<EventReference | null> => {
		const match =
			/^at:\/\/(did:(?:plc:[a-z2-7]{24}|web:[a-zA-Z0-9.-]+))\/community\.lexicon\.calendar\.event\/([234567abcdefghij][234567a-z]{12})$/.exec(
				uri,
			);
		if (!match?.[1] || !match[2]) return null;
		const did = match[1];
		const key = match[2];
		const hit = cache.get(uri);
		if (hit && hit.expires > now()) return hit.value;
		const active = pending.get(uri);
		if (active) return active;
		const operation = (async () => {
			try {
				const signal = AbortSignal.timeout(8000);
				const identity = await options.resolveIdentity(did, signal);
				if (identity.did !== did || identity.didDoc.id !== did) return null;
				const services =
					identity.didDoc.service?.filter(
						(service) =>
							(service.id === "#atproto_pds" || service.id === `${did}#atproto_pds`) &&
							service.type === "AtprotoPersonalDataServer",
					) ?? [];
				if (services.length !== 1 || typeof services[0]?.serviceEndpoint !== "string") return null;
				const endpoint = new URL(services[0].serviceEndpoint);
				if (
					endpoint.protocol !== "https:" ||
					endpoint.username ||
					endpoint.password ||
					endpoint.search ||
					endpoint.hash ||
					endpoint.pathname !== "/"
				)
					return null;
				const query = new URLSearchParams({
					repo: did,
					collection: "community.lexicon.calendar.event",
					rkey: key,
				});
				const response = await fetcher(
					`${endpoint.origin}/xrpc/com.atproto.repo.getRecord?${query}`,
					{ redirect: "error", signal },
				);
				const bytes = await boundedBytes(response, 65536);
				if (!bytes) return null;
				const record: unknown = JSON.parse(Buffer.from(bytes).toString("utf8"));
				if (
					!record ||
					typeof record !== "object" ||
					!("uri" in record) ||
					record.uri !== uri ||
					!("cid" in record) ||
					typeof record.cid !== "string" ||
					!/^bafyre[i-p][a-z2-7]{51}[aeimquy4]$/.test(record.cid) ||
					!("value" in record) ||
					!record.value ||
					typeof record.value !== "object" ||
					!("$type" in record.value) ||
					record.value.$type !== "community.lexicon.calendar.event"
				)
					return null;
				const value = { uri, cid: record.cid };
				if (cache.size >= 8) cache.clear();
				cache.set(uri, { value, expires: now() + 30000 });
				return value;
			} catch {
				return null;
			}
		})();
		pending.set(uri, operation);
		try {
			return await operation;
		} finally {
			pending.delete(uri);
		}
	};
}
