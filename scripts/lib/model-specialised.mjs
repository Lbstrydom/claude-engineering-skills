/**
 * @fileoverview Is an OpenAI model id a SPECIALISED model rather than a general one?
 *
 * A domain- or modality-specialised model (`gpt-6.2-sol-healthcare`,
 * `gpt-4o-audio-preview`, `gpt-5-codex`, `gpt-4o-search-preview`) must never be
 * a `latest-*` answer. On 2026-11-29 `latest-gpt` resolved to
 * gpt-6.2-sol-healthcare in every repo: the parser read `-healthcare` as a
 * harmless suffix, the picker only excluded lite tiers, and 6.2 was the newest
 * version in the live catalog — so audits and brainstorms ran on it.
 *
 * The test is an ALLOWLIST of the variant segments a general model may carry:
 * tier words (old and new generations), the `chat`/`latest`/`preview`/`instruct`
 * aliases, snapshot-date pieces (`2025`, `03`, `01`) and a context tag (`16k`).
 * A new specialised family (healthcare, search, audio, realtime, transcribe,
 * codex, image, ...) is excluded by default, where a denylist would admit each
 * one until someone noticed.
 *
 * @module scripts/lib/model-specialised
 */

const GENERAL_OPENAI_SEGMENT_RE = /^(?:mini|nano|luna|pro|sol|terra|astra|turbo|chat|latest|preview|instruct|\d{2,4}|\d+k)$/;

/**
 * @param {string|null} variant - the parsed variant (everything after `gpt-<version>-`)
 * @returns {boolean} true when any segment is outside the general allowlist
 */
export function isSpecialisedOpenAIVariant(variant) {
  return (variant || '').split('-').some((seg) => seg !== '' && !GENERAL_OPENAI_SEGMENT_RE.test(seg));
}

/**
 * Segments that name a KNOWN specialised family. Only the freshness report uses
 * this: a model excluded by the allowlist above is still flagged for a human
 * when it is newer than the best general one (it may be a new general tier
 * name), unless one of these words says it is a domain or modality model.
 */
const KNOWN_SPECIALISED_SEGMENT_RE = /^(?:healthcare|medical|legal|finance|audio|realtime|search|transcribe|tts|codex|image|vision|embedding|moderation|computer|use)$/;

/** @param {string|null} variant @returns {boolean} */
export function isKnownSpecialisedOpenAIVariant(variant) {
  return (variant || '').split('-').some((seg) => KNOWN_SPECIALISED_SEGMENT_RE.test(seg));
}
