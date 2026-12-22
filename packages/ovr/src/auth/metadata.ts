/// <reference types="node" />
import { Codec, Mime, Size, Time } from "../util/index.js";
import type { Auth } from "./index.js";

/** Downloads a document, `Auth.Options.fetch` */
type Fetch = NonNullable<Auth.Options["fetch"]>;

/** The address is a special-use one, the host's final answer */
class Refused extends Error {}

/** Fetches OAuth client ID metadata documents. */
export class Metadata {
	/** Largest document, as the specification recommends */
	static readonly #limit = 5 * Size.kb;

	/**
	 * Special-use addresses, RFC 6890 and the IANA registries. IPv4-mapped
	 * addresses are checked against the IPv4 ranges, so `::ffff:0:0/96` is not
	 * listed, it would block every IPv4 address.
	 */
	static readonly #special = [
		"0.0.0.0/8",
		"10.0.0.0/8",
		"100.64.0.0/10",
		"127.0.0.0/8",
		"169.254.0.0/16",
		"172.16.0.0/12",
		"192.0.0.0/24",
		"192.0.2.0/24",
		"192.88.99.0/24",
		"192.168.0.0/16",
		"198.18.0.0/15",
		"198.51.100.0/24",
		"203.0.113.0/24",
		"224.0.0.0/4",
		"240.0.0.0/4",
		"::/96",
		"64:ff9b::/96",
		"64:ff9b:1::/48",
		"100::/64",
		"2001::/23",
		"2001:db8::/32",
		"2002::/16",
		"3fff::/20",
		"5f00::/16",
		"fc00::/7",
		"fe80::/10",
		"fec0::/10",
		"ff00::/8",
	];

	/** `true` in Node.js and Bun, where the default checks the connection's address */
	static get supported() {
		return /^(?:Node\.js|Bun)\//.test(navigator.userAgent);
	}

	/**
	 * The default, which connects only to public addresses. A client ID is a
	 * URL the agent chooses, so a hostname could resolve to the server's own
	 * network. The address is checked when the connection resolves it, so the
	 * name cannot pass the check and then resolve somewhere else.
	 */
	static readonly #guarded: Fetch = (url, init) => {
		const https = process.getBuiltinModule("node:https");
		const dns = process.getBuiltinModule("node:dns");
		const net = process.getBuiltinModule("node:net");
		const { Readable } = process.getBuiltinModule("node:stream");

		const family = (address: string) => (net.isIPv6(address) ? "ipv6" : "ipv4");

		const blocked = new net.BlockList();
		for (const subnet of Metadata.#special) {
			const [address = "", prefix] = subnet.split("/");
			blocked.addSubnet(address, Number(prefix), family(address));
		}

		const special = (address: string) =>
			blocked.check(address, family(address));

		// an address in the URL is connected to without a lookup
		const host = url.hostname.replace(/^\[|\]$/g, "");
		if (net.isIP(host) && special(host)) return Promise.reject(new Refused());

		return new Promise((resolve, reject) => {
			https
				.get(
					url,
					{
						// a new connection, a pooled one may not have had its address checked
						agent: false,
						headers: init.headers,
						signal: init.signal,
						lookup: async (hostname, options, callback) => {
							// Not `dns.lookup`, which cannot be stopped and holds one of the
							// few threads Node resolves names on, so a name whose server
							// never answers would keep every other connection waiting
							const resolver = new dns.promises.Resolver({
								timeout: Time.second,
								tries: 2,
							});
							init.signal.addEventListener("abort", () => resolver.cancel(), {
								once: true,
							});
							const [v4, v6] = await Promise.allSettled([
								resolver.resolve4(hostname),
								resolver.resolve6(hostname),
							]);
							const all = [
								...(v4.status === "fulfilled" ? v4.value : []),
								...(v6.status === "fulfilled" ? v6.value : []),
							].map((address) => ({ address, family: net.isIP(address) }));

							if (!all.length)
								return callback((v4 as PromiseRejectedResult).reason, "", 0);
							if (all.some(({ address }) => special(address)))
								return callback(new Refused(), "", 0);
							if (options.all) return (callback as Function)(null, all);
							callback(null, all[0]!.address, all[0]!.family);
						},
					},
					(res) => {
						const status = res.statusCode ?? 0;
						if (status !== 200) {
							res.destroy();
							// a status a `Response` cannot hold is a passing failure
							return resolve(
								new Response(null, {
									status: status >= 200 && status <= 599 ? status : 502,
								}),
							);
						}
						resolve(
							new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>),
						);
					},
				)
				.on("error", reject)
				// a connection can end with neither, such as after a 101, and the
				// download would never settle. After a response this does nothing
				.on("close", () => reject(new Error("Connection closed")));
		});
	};

	/**
	 * @param url Client ID
	 * @param fetch `Auth.Options.fetch`, or the default
	 * @returns The parsed document, `undefined` when the host's answer is final,
	 * such as a 404 or an invalid document, or `null` when a retry may succeed:
	 * a timeout, a network error, or a 5xx or 429 response
	 */
	static async fetch(url: URL, fetch = Metadata.#guarded): Promise<unknown> {
		const chunks: Uint8Array<ArrayBuffer>[] = [];

		try {
			const res = await fetch(url, {
				redirect: "manual",
				headers: { accept: Mime.type.json },
				// for the whole download, a response sent slowly cannot hold it open
				signal: AbortSignal.timeout(5 * Time.second),
			});

			// redirects are not followed
			if (res.status !== 200) {
				await res.body?.cancel();
				return res.status < 500 && res.status !== 429 ? undefined : null;
			}

			if (res.body) {
				const reader = res.body.getReader();
				let size = 0;
				let finished = false;
				try {
					for (;;) {
						const { done, value } = await reader.read();
						if (done) {
							finished = true;
							break;
						}
						if ((size += value.length) > Metadata.#limit) return;
						chunks.push(value);
					}
				} finally {
					if (!finished) await reader.cancel().catch(() => {});
					reader.releaseLock();
				}
			}
		} catch (error) {
			// a special-use address is final, a timeout or network error is not
			return error instanceof Refused ? undefined : null;
		}

		try {
			const text = Codec.decode(await new Blob(chunks).bytes());
			// a document of `null` is invalid, not a passing failure
			return JSON.parse(text) ?? undefined;
		} catch {
			return;
		}
	}
}
