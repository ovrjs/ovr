import { Codec } from "../util/index.js";
import { Issue } from "./issue.js";

export namespace COSE {
	/** A signature algorithm a passkey may use */
	export interface Algorithm {
		/** COSE algorithm identifier */
		readonly alg: number;
		/** Its name, Web Crypto's own for ML-DSA */
		readonly name: "ES256" | "ML-DSA-44" | "ML-DSA-65";
		/** SPKI header its public key follows */
		readonly prefix: Uint8Array;
		/** Length of the public key that follows the header */
		readonly size: number;
	}
}

/** COSE (CBOR Object Signing and Encryption) key format utilities */
export class COSE {
	/**
	 * @param oid Last byte of the algorithm's OID, 2.16.840.1.101.3.4.3.x
	 * @param size Length of the public key
	 * @returns SPKI header for an ML-DSA public key (RFC 9881)
	 */
	static #header(oid: number, size: number) {
		const bits = size + 1;
		const all = bits + 17;

		return new Uint8Array([
			0x30,
			0x82,
			all >> 8,
			all & 255,
			0x30,
			0x0b,
			0x06,
			0x09,
			0x60,
			0x86,
			0x48,
			0x01,
			0x65,
			0x03,
			0x04,
			0x03,
			oid,
			0x03,
			0x82,
			bits >> 8,
			bits & 255,
			0x00,
		]);
	}

	/** ES256, an uncompressed P-256 point, which every authenticator makes */
	static readonly es256: COSE.Algorithm = {
		alg: -7,
		name: "ES256",
		prefix: new Uint8Array([
			0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02,
			0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03,
			0x42, 0x00, 0x04,
		]),
		size: 64,
	};

	/** Every algorithm a stored passkey may have, the preferred first */
	static readonly #known: readonly COSE.Algorithm[] = [
		{
			alg: -49,
			name: "ML-DSA-65",
			prefix: COSE.#header(0x12, 1952),
			size: 1952,
		},
		{
			alg: -48,
			name: "ML-DSA-44",
			prefix: COSE.#header(0x11, 1312),
			size: 1312,
		},
		COSE.es256,
	];

	/** The algorithms the runtime verifies, once asked */
	static #algorithms?: readonly COSE.Algorithm[];

	/**
	 * What a new passkey may sign with, the preferred first: the post-quantum
	 * ML-DSA (RFC 9964) where the runtime's Web Crypto verifies it, then
	 * ES256. Asked when a passkey is first used, since the answer has the
	 * runtime load its cryptography, which would slow every app's start.
	 */
	static get algorithms() {
		return (COSE.#algorithms ??= COSE.#known.filter(
			(algorithm) =>
				algorithm === COSE.es256 ||
				(
					globalThis.SubtleCrypto as
						| { supports?(operation: string, algorithm: string): boolean }
						| undefined
				)?.supports?.("verify", algorithm.name),
		));
	}

	/**
	 * @param spki Public key, as SPKI
	 * @returns The algorithm its header names, if it is one a passkey may have
	 */
	static algorithm(spki: Uint8Array) {
		return COSE.#known.find(
			({ prefix, size }) =>
				spki.length === prefix.length + size &&
				prefix.every((byte, i) => spki[i] === byte),
		);
	}

	/**
	 * Convert COSE public key to SPKI format.
	 *
	 * An EC2 key is a P-256 point (ES256, alg -7), and an AKP key is
	 * ML-DSA's (alg -48 or -49).
	 *
	 * @param cose - COSE key map with type, algorithm, and the key
	 * @returns SPKI encoded public key as bytes
	 * @throws Issue if key type, algorithm, or the key are invalid
	 */
	static toSPKI(cose: Map<number, number | Uint8Array>) {
		const algorithm = COSE.algorithms.find(({ alg }) => alg === cose.get(3));
		if (!algorithm) throw new Issue("COSE algorithm");

		if (algorithm !== COSE.es256) {
			// an Algorithm Key Pair, whose key is the algorithm's own bytes
			if (cose.get(1) !== 7) throw new Issue("COSE type");

			const key = cose.get(-1);

			if (!(key instanceof Uint8Array) || key.length !== algorithm.size)
				throw new Issue("COSE key");

			return new Uint8Array([...algorithm.prefix, ...key]);
		}

		if (cose.get(1) !== 2) throw new Issue("COSE type");
		if (cose.get(-1) !== 1) throw new Issue("COSE curve");

		const x = cose.get(-2); // COSE label -2 = x coordinate
		const y = cose.get(-3); // COSE label -3 = y coordinate

		if (
			!(x instanceof Uint8Array) ||
			!(y instanceof Uint8Array) ||
			x.length !== 32 ||
			y.length !== 32
		)
			throw new Issue("COSE coordinates");

		return new Uint8Array([...algorithm.prefix, ...x, ...y]);
	}
}

export namespace CBOR {
	/** A map's key */
	export type Key = number | string;

	/** A decoded value */
	export type Value =
		number | string | boolean | null | Uint8Array | Map<Key, Value> | Value[];
}

/** CBOR (Concise Binary Object Representation) decoder for WebAuthn data */
export class CBOR {
	/** Encoded data to decode */
	readonly #data: Uint8Array;

	/** Current read position in data */
	#offset = 0;

	/**
	 * Create a new CBOR instance
	 *
	 * @param data WebAuthn data
	 */
	constructor(data: Uint8Array) {
		if (data.length > 65536) throw new Issue("CBOR size");
		this.#data = data;
	}

	/**
	 * Decode attestation object and extract authenticator data.
	 *
	 * Only supports fmt === "none", other formats may throw earlier depending on CBOR contents
	 *
	 * @returns Authenticator data bytes
	 * @throws Issue if CBOR structure is invalid
	 */
	decodeAttestation() {
		const value = this.#parseNext();

		if (value instanceof Map) {
			const authData = value.get("authData");

			const statement = value.get("attStmt");
			if (
				value.get("fmt") === "none" &&
				authData instanceof Uint8Array &&
				statement instanceof Map &&
				statement.size === 0 &&
				this.#offset === this.#data.length
			) {
				return authData;
			}
		}

		throw new Issue("credential");
	}

	/**
	 * Decode COSE key from CBOR format.
	 *
	 * @returns COSE key map with numeric labels
	 * @throws Issue if CBOR structure is invalid
	 */
	decodeCOSEKey() {
		const value = this.#parseNext();

		if (!(value instanceof Map)) {
			throw new Issue("CBOR map");
		}

		const result = new Map<number, number | Uint8Array>();

		for (const [k, v] of value) {
			if (typeof k !== "number") {
				throw new Issue("COSE labels");
			}

			if (typeof v !== "number" && !(v instanceof Uint8Array)) {
				throw new Issue("COSE value");
			}

			result.set(k, v);
		}

		return result;
	}

	/** Bytes consumed by the last decoded value. */
	get offset() {
		return this.#offset;
	}

	/** Decode authenticator extensions as a CBOR map. */
	decodeExtensions() {
		const value = this.#parseNext();
		if (
			!(value instanceof Map) ||
			[...value.keys()].some((key) => typeof key !== "string")
		)
			throw new Issue("CBOR extensions");
		return value;
	}

	/**
	 * Read n bytes and advance offset.
	 *
	 * @param n - Number of bytes to read
	 * @returns Subarray of data
	 */
	#read(n: number) {
		const end = this.#offset + n;

		if (end > this.#data.length) {
			throw new Issue("CBOR stream");
		}

		return this.#data.subarray(this.#offset, (this.#offset = end));
	}

	/**
	 * Read a big-endian unsigned integer from n bytes.
	 *
	 * @param bytes - Number of bytes to read (1, 2, or 4)
	 * @returns Decoded unsigned integer
	 * @throws Issue if the stream ends first
	 */
	#readUint(bytes: number) {
		let value = 0;
		for (const byte of this.#read(bytes)) value = value * 256 + byte;
		return value;
	}

	/**
	 * Parse next CBOR value from stream.
	 *
	 * @param depth How deeply nested the value is, at most 8
	 * @returns Decoded value (primitives, Uint8Array, or Map)
	 * @throws Issue if stream is malformed
	 */
	#parseNext(depth = 0): CBOR.Value {
		if (depth > 8) throw new Issue("CBOR depth");

		const initial = this.#read(1)[0]!;
		const major = initial >> 5;
		const minor = initial & 0x1f;

		if (major === 7) {
			if (minor === 20) return false;
			if (minor === 21) return true;
			if (minor === 22) return null;
			throw new Issue(`CBOR type ${major}`);
		}

		let length: number;
		if (minor < 24) {
			length = minor;
		} else if (minor < 27) {
			// 24, 25 and 26 are followed by 1, 2 and 4 bytes
			length = this.#readUint(2 ** (minor - 24));
		} else {
			throw new Issue("CBOR length");
		}

		if (major === 0) return length;
		if (major === 1) return -1 - length;
		if (major === 2) return this.#read(length);
		if (major === 3) {
			try {
				return Codec.decode(this.#read(length));
			} catch {
				throw new Issue("CBOR text");
			}
		}
		if (major === 4 || major === 5) {
			if (length > 128) throw new Issue("CBOR entries");
			if (major === 4)
				return Array.from({ length }, () => this.#parseNext(depth + 1));

			const map = new Map<CBOR.Key, CBOR.Value>();

			for (let i = 0; i < length; i++) {
				const k = this.#parseNext(depth + 1);

				if (typeof k !== "number" && typeof k !== "string") {
					throw new Issue("CBOR key");
				}

				if (map.has(k)) throw new Issue("CBOR duplicate key");
				map.set(k, this.#parseNext(depth + 1));
			}

			return map;
		}

		throw new Issue(`CBOR type ${major}`);
	}
}
