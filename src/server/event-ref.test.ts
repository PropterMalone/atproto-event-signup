import { expect, it, vi } from "vitest";
import { createEventRefResolver } from "./event-ref.js";

const did = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const uri = `at://${did}/community.lexicon.calendar.event/3mabc23456722`;
const cidA = `bafyreia${"a".repeat(51)}`;
const cidB = `bafyreia${"b".repeat(50)}a`;
const identity = {
	did,
	didDoc: {
		id: did,
		service: [
			{
				id: "#atproto_pds",
				type: "AtprotoPersonalDataServer",
				serviceEndpoint: "https://pds.example.test",
			},
		],
	},
};
it("coalesces lookups, refreshes edited CIDs after 30 seconds and never returns expired fallback on failure", async () => {
	let now = 0;
	let cid = cidA;
	const fetcher = vi.fn(async () =>
		Response.json({ uri, cid, value: { $type: "community.lexicon.calendar.event" } }),
	);
	const resolveIdentity = vi.fn(async () => identity);
	const resolve = createEventRefResolver({ resolveIdentity, fetch: fetcher, now: () => now });
	expect(await Promise.all([resolve(uri), resolve(uri)])).toEqual([
		{ uri, cid: cidA },
		{ uri, cid: cidA },
	]);
	expect(fetcher).toHaveBeenCalledTimes(1);
	cid = cidB;
	now = 29999;
	expect(await resolve(uri)).toEqual({ uri, cid: cidA });
	now = 30000;
	expect(await resolve(uri)).toEqual({ uri, cid: cidB });
	now = 60000;
	fetcher.mockRejectedValue(Error("unavailable"));
	expect(await resolve(uri)).toBeNull();
	expect(await resolve(uri)).toBeNull();
	expect(fetcher).toHaveBeenCalledTimes(4);
});
it.each([
	"wrong DID",
	"wrong document",
	"HTTP endpoint",
	"wrong URI",
	"invalid CID",
	"wrong type",
	"not found",
])("fails closed for %s", async (failure) => {
	const resolved = structuredClone(identity);
	if (failure === "wrong DID") resolved.did = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
	if (failure === "wrong document") resolved.didDoc.id = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
	if (failure === "HTTP endpoint")
		resolved.didDoc.service[0]!.serviceEndpoint = "http://127.0.0.1:8080";
	const fetcher = vi.fn(async () =>
		Response.json(
			{
				uri: failure === "wrong URI" ? `${uri}x` : uri,
				cid: failure === "invalid CID" ? "not-a-cid" : cidA,
				value: {
					$type: failure === "wrong type" ? "other.event" : "community.lexicon.calendar.event",
				},
			},
			{ status: failure === "not found" ? 404 : 200 },
		),
	);
	const resolve = createEventRefResolver({ resolveIdentity: async () => resolved, fetch: fetcher });
	expect(await resolve(uri)).toBeNull();
	if (["wrong DID", "wrong document", "HTTP endpoint"].includes(failure))
		expect(fetcher).not.toHaveBeenCalled();
});
