import { Codec } from "../util/index.js";
import type { Auth } from "./index.js";
import { Issue } from "./issue.js";

/** Internal integrity protection with explicit authentication purposes. */
export class Token {
	/** Signing keys by secret, imported once */
	static readonly #keys = new Map<string, Promise<CryptoKey>>();

	/**
	 * @param secret Secret to sign with
	 * @returns Its HMAC key
	 */
	static #key(secret: string) {
		let key = Token.#keys.get(secret);
		if (!key) {
			if (Token.#keys.size >= 16)
				Token.#keys.delete(Token.#keys.keys().next().value!);
			key = crypto.subtle
				.importKey(
					"raw",
					Codec.encode(secret),
					{ name: "HMAC", hash: "SHA-256" },
					false,
					["sign", "verify"],
				)
				.catch((error: unknown) => {
					Token.#keys.delete(secret);
					throw error;
				});
			Token.#keys.set(secret, key);
		}
		return key;
	}

	/** @returns A new random value of 256 bits, base64url, such as a challenge or code */
	static random() {
		return Codec.Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)));
	}

	/**
	 * Seal a payload for exactly one authentication purpose.
	 *
	 * @param secret Secret, or secrets newest first, the first signs
	 * @param purpose What the token is for, which `open` must be given
	 * @param value Payload
	 * @returns The payload with its purpose and signature
	 */
	static async seal(
		secret: Auth.Options["secret"],
		purpose: "session" | "passkey" | "consent",
		value: string,
	) {
		const payload = `${purpose}:${value}`;
		return `${payload}.${Codec.Base64Url.encode(
			new Uint8Array(
				await crypto.subtle.sign(
					"HMAC",
					await Token.#key([secret].flat()[0]!),
					Codec.encode(payload),
				),
			),
		)}`;
	}

	/**
	 * Verify both integrity and purpose before exposing the payload.
	 *
	 * @param secret Secret, or secrets newest first, any of which may have signed it
	 * @param purpose What the token must be for
	 * @param token Sealed token
	 * @returns The payload
	 * @throws {Issue} When the token is invalid, or for another purpose
	 */
	static async open(
		secret: Auth.Options["secret"],
		purpose: "session" | "passkey" | "consent",
		token: string,
	) {
		const dot = token.lastIndexOf(".");
		if (dot > 0 && token.startsWith(`${purpose}:`)) {
			try {
				const text = token.slice(dot + 1);
				const signature = Codec.Base64Url.decode(text);
				// one spelling per signature, as it was issued
				if (Codec.Base64Url.encode(signature) !== text)
					throw new Issue("token");
				const payload = Codec.encode(token.slice(0, dot));
				for (const key of [secret].flat())
					if (
						await crypto.subtle.verify(
							"HMAC",
							await Token.#key(key),
							signature,
							payload,
						)
					)
						return token.slice(purpose.length + 1, dot);
			} catch {
				// malformed signatures are authentication failures
			}
		}
		throw new Issue("token");
	}
}
