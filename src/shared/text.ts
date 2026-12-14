/**
 * Text helpers shared by main and renderer. They make Arabic and English data
 * consistent (Excel imports often mix spellings, digits and extra spaces).
 */

const ARABIC_INDIC_DIGITS = /[٠-٩]/g // ٠١٢٣٤٥٦٧٨٩
const EASTERN_ARABIC_DIGITS = /[۰-۹]/g // ۰۱۲۳۴۵۶۷۸۹ (Persian/Urdu forms)
// Control characters except tab/newline; zero-width and bidi marks that sneak in from copy-paste.
const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩﻿]/g

/** Converts Arabic-Indic digits (٣٠٫٥) to Latin digits (30.5). */
export function toLatinDigits(value: string): string {
  return value
    .replace(ARABIC_INDIC_DIGITS, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(EASTERN_ARABIC_DIGITS, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.') // Arabic decimal separator
    .replace(/٬/g, ',') // Arabic thousands separator
}

/** Unicode-normalises, removes invisible characters, trims and collapses whitespace. */
export function cleanText(value: string): string {
  return value.normalize('NFC').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim()
}

/** Like cleanText but keeps line breaks (for notes and addresses). */
export function cleanMultilineText(value: string): string {
  return value
    .normalize('NFC')
    .replace(INVISIBLE, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[^\S\n]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Search key: lower-case, Latin digits, and the common Arabic spelling variants folded
 * together (أ/إ/آ → ا, ى → ي, ة → ه, ؤ → و, ئ → ي, no diacritics or tatweel), so that
 * "مكتبة الأمل" finds "مكتبه الامل".
 */
export function normalizeForSearch(value: string): string {
  return toLatinDigits(cleanText(value))
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '') // tashkeel, superscript alef, tatweel
    .replace(/[آأإٱ]/g, 'ا') // آ أ إ ٱ → ا
    .replace(/ى/g, 'ي') // ى → ي
    .replace(/ة/g, 'ه') // ة → ه
    .replace(/ؤ/g, 'و') // ؤ → و
    .replace(/ئ/g, 'ي') // ئ → ي
}

/** Normalised key for comparing customer codes (codes are unique ignoring case). */
export function codeKey(code: string): string {
  return cleanText(toLatinDigits(code)).toUpperCase()
}
