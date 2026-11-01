import { type EditorControl, isEditorControl, getEditorControlFromTarget } from '../site/editor-control';
import { BABEL_TRANSCRIPT_ROW_SELECTOR } from '../core/babel-editor-contract';

type TextSelectionControl = HTMLInputElement | HTMLTextAreaElement | EditorControl;

const INTEGER_PATTERN = /^-?\d+$/;
const DECIMAL_COMMA_PATTERN = /^-?\d+,\d+$/;
const SLASH_FRACTION_PATTERN = /^(-?\d+)\s*\/\s*([1-9]\d*)$/;
const INTEGER_RANGE_PATTERN = /^-?\d+(?:\s*-\s*-?\d+)+$/;
const PERCENT_PATTERN = /^(-?\d+)\s*%$/;
const MAX_SUPPORTED_DIGITS = 12;

const HUNDREDS = [
  'сто',
  'двести',
  'триста',
  'четыреста',
  'пятьсот',
  'шестьсот',
  'семьсот',
  'восемьсот',
  'девятьсот'
];

const TENS = [
  'двадцать',
  'тридцать',
  'сорок',
  'пятьдесят',
  'шестьдесят',
  'семьдесят',
  'восемьдесят',
  'девяносто'
];

const TEENS = [
  'десять',
  'одиннадцать',
  'двенадцать',
  'тринадцать',
  'четырнадцать',
  'пятнадцать',
  'шестнадцать',
  'семнадцать',
  'восемнадцать',
  'девятнадцать'
];

/** Indexed by digit; the feminine forms serve thousands and fraction numerators. */
const DIGIT_WORDS = ['ноль', 'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять'];
const FEMININE_DIGIT_WORDS = ['ноль', 'одна', 'две', ...DIGIT_WORDS.slice(3)];

const SCALE_FORMS: Array<[string, string, string]> = [
  ['', '', ''],
  ['тысяча', 'тысячи', 'тысяч'],
  ['миллион', 'миллиона', 'миллионов'],
  ['миллиард', 'миллиарда', 'миллиардов']
];

const SPOKEN_DIGIT_WORDS = new Map(
  [...DIGIT_WORDS, ...FEMININE_DIGIT_WORDS].map((word, index) => [word, String(index % 10)])
);

/** Singular and plural fraction denominators, indexed from 2. */
const FRACTION_DENOMINATORS = [
  ['вторая', 'вторых'],
  ['третья', 'третьих'],
  ['четвертая', 'четвертых'],
  ['пятая', 'пятых'],
  ['шестая', 'шестых'],
  ['седьмая', 'седьмых'],
  ['восьмая', 'восьмых'],
  ['девятая', 'девятых'],
  ['десятая', 'десятых'],
  ['одиннадцатая', 'одиннадцатых'],
  ['двенадцатая', 'двенадцатых'],
  ['тринадцатая', 'тринадцатых'],
  ['четырнадцатая', 'четырнадцатых'],
  ['пятнадцатая', 'пятнадцатых'],
  ['шестнадцатая', 'шестнадцатых'],
  ['семнадцатая', 'семнадцатых'],
  ['восемнадцатая', 'восемнадцатых'],
  ['девятнадцатая', 'девятнадцатых'],
  ['двадцатая', 'двадцатых']
];

function dispatchInputEvent(element: HTMLInputElement | HTMLTextAreaElement) {
  element.dispatchEvent(
    typeof InputEvent === 'function'
      ? new InputEvent('input', {
          bubbles: true,
          cancelable: false,
          data: null,
          inputType: 'insertText'
        })
      : new Event('input', {
          bubbles: true,
          cancelable: false
        })
  );
}

function setTextControlValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;

  if (typeof setter === 'function') {
    setter.call(element, value);
  } else {
    element.value = value;
  }
}

export function isTextControl(
  element: EventTarget | null
): element is HTMLInputElement | HTMLTextAreaElement {
  if (element instanceof HTMLTextAreaElement) {
    return true;
  }

  if (!(element instanceof HTMLInputElement)) {
    return false;
  }

  return ['text', 'search', 'url', 'tel', 'password', 'email', 'number'].includes(element.type || 'text');
}

function pickPluralForm(value: number, one: string, twoToFour: string, many: string) {
  const absolute = Math.abs(value);
  const mod10 = absolute % 10;
  const mod100 = absolute % 100;

  if (mod10 === 1 && mod100 !== 11) {
    return one;
  }

  if (mod10 >= 2 && mod10 <= 4 && !(mod100 >= 12 && mod100 <= 14)) {
    return twoToFour;
  }

  return many;
}

function threeDigitToWords(value: number, isFeminine: boolean) {
  const parts: string[] = [];
  const hundreds = Math.floor(value / 100);
  const remainder = value % 100;
  const tens = Math.floor(remainder / 10);
  const units = remainder % 10;

  if (hundreds > 0) {
    parts.push(HUNDREDS[hundreds - 1]);
  }

  if (remainder >= 10 && remainder <= 19) {
    parts.push(TEENS[remainder - 10]);
    return parts.join(' ');
  }

  if (tens >= 2) {
    parts.push(TENS[tens - 2]);
  }

  if (units > 0) {
    parts.push((isFeminine ? FEMININE_DIGIT_WORDS : DIGIT_WORDS)[units]);
  }

  return parts.join(' ');
}

/** Russian words for a signed integer, or '' beyond {@link MAX_SUPPORTED_DIGITS} significant digits. */
function integerTextToRussianWords(numberText: string, lastTriadFeminine = false) {
  const signPrefix = numberText.startsWith('-') ? 'минус ' : '';
  let digits = (signPrefix ? numberText.slice(1) : numberText).replace(/^0+/, '');
  if (!digits) {
    return `${signPrefix}ноль`;
  }

  if (digits.length > MAX_SUPPORTED_DIGITS) {
    return '';
  }

  const triads: string[] = [];
  while (digits.length > 0) {
    triads.unshift(digits.slice(-3));
    digits = digits.slice(0, -3);
  }

  const parts: string[] = [];
  for (let index = 0; index < triads.length; index += 1) {
    const triadValue = Number(triads[index]);
    if (!triadValue) {
      continue;
    }

    const scaleIndex = triads.length - index - 1;
    const isFeminine = scaleIndex === 1 || (scaleIndex === 0 && lastTriadFeminine);
    const triadWords = threeDigitToWords(triadValue, isFeminine);
    if (scaleIndex > 0) {
      const [one, twoToFour, many] = SCALE_FORMS[scaleIndex];
      parts.push(`${triadWords} ${pickPluralForm(triadValue, one, twoToFour, many)}`);
    } else {
      parts.push(triadWords);
    }
  }

  return `${signPrefix}${parts.join(' ')}`;
}

export function buildSkazFromSlashFraction(selectedText: string) {
  const trimmed = selectedText.trim();
  const match = trimmed.match(SLASH_FRACTION_PATTERN);
  if (!match) {
    return null;
  }

  const [, numeratorText, denominatorText] = match;
  const denominator = FRACTION_DENOMINATORS[Number(denominatorText) - 2];
  const numeratorWords = integerTextToRussianWords(numeratorText, true);
  if (!denominator || !numeratorWords) {
    return null;
  }

  const [singular, plural] = denominator;
  const denominatorWord = pickPluralForm(Number(numeratorText), singular, denominatorText === '4' ? 'четверти' : plural, plural);
  return `${trimmed} {СКАЗ: ${numeratorWords} ${denominatorWord}}`;
}

export function formatGroupedIntegerText(numberText: string) {
  if (!INTEGER_PATTERN.test(numberText)) {
    return numberText;
  }

  const sign = numberText.startsWith('-') ? '-' : '';
  const digits = sign ? numberText.slice(1) : numberText;
  if (digits.length <= 3 || digits.startsWith('0')) {
    return numberText;
  }

  return `${sign}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}`;
}

export function formatGroupedDecimalText(numberText: string) {
  if (!DECIMAL_COMMA_PATTERN.test(numberText)) {
    return numberText;
  }

  const sign = numberText.startsWith('-') ? '-' : '';
  const [integerPart, fractionPart] = (sign ? numberText.slice(1) : numberText).split(',');
  return `${sign}${formatGroupedIntegerText(integerPart)},${fractionPart}`;
}

export function buildExpandedSkazText(selectedText: string) {
  const trimmed = selectedText.trim();
  if (DECIMAL_COMMA_PATTERN.test(trimmed)) {
    const signPrefix = trimmed.startsWith('-') ? 'минус ' : '';
    const [integerPart, fractionPart] = (signPrefix ? trimmed.slice(1) : trimmed).split(',');
    const integerWords = integerTextToRussianWords(integerPart);
    if (!integerWords) {
      return null;
    }

    const fractionWords = Array.from(fractionPart, (digit) => DIGIT_WORDS[Number(digit)]).join(' ');
    return `${formatGroupedDecimalText(trimmed)} {СКАЗ: ${signPrefix}${integerWords} и ${fractionWords}}`;
  }

  if (!INTEGER_PATTERN.test(trimmed)) {
    return null;
  }

  const words = integerTextToRussianWords(trimmed);
  return words ? `${formatGroupedIntegerText(trimmed)} {СКАЗ: ${words}}` : null;
}

export function buildExpandedSkazForNumericPattern(selectedText: string) {
  const trimmed = selectedText.trim();
  const percentMatch = trimmed.match(PERCENT_PATTERN);
  if (percentMatch) {
    const digits = percentMatch[1];
    const words = integerTextToRussianWords(digits);
    if (!words) {
      return null;
    }

    const percentWord = pickPluralForm(Number(digits), 'процент', 'процента', 'процентов');
    return `${formatGroupedIntegerText(digits)} % {СКАЗ: ${words} ${percentWord}}`;
  }

  if (!INTEGER_RANGE_PATTERN.test(trimmed)) {
    return null;
  }

  const parts = trimmed.split(/\s*-\s*/);
  const words = parts.map((part) => integerTextToRussianWords(part));
  if (words.some((part) => !part)) {
    return null;
  }

  return `${parts.map(formatGroupedIntegerText).join('-')} {СКАЗ: ${words.join(' ')}}`;
}

export function buildSkazFromSpokenDigitSequence(selectedText: string) {
  const trimmed = selectedText.trim();
  const tokens = trimmed.toLowerCase().split(/\s+/);
  if (tokens.length < 2) {
    return null;
  }

  const digits = tokens.map((token) => SPOKEN_DIGIT_WORDS.get(token));
  if (digits.some((digit) => !digit)) {
    return null;
  }

  return `${digits.join('-')} {СКАЗ: ${trimmed}}`;
}

export function buildAutoConvertedNumberText(selectedText: string) {
  return (
    buildExpandedSkazText(selectedText) ??
    buildSkazFromSlashFraction(selectedText) ??
    buildExpandedSkazForNumericPattern(selectedText) ??
    buildSkazFromSpokenDigitSequence(selectedText)
  );
}

export function replaceSelectionInTextControl(
  control: TextSelectionControl,
  replacement: string,
  cursorOffset?: number
): boolean {
  if (!isEditorControl(control) && control.closest(BABEL_TRANSCRIPT_ROW_SELECTOR)) {
    const owned = getEditorControlFromTarget(control);
    return owned ? replaceSelectionInTextControl(owned, replacement, cursorOffset) : false;
  }
  if (control.readOnly || (!(isEditorControl(control)) && control.disabled)) return false;
  const start = typeof control.selectionStart === 'number' ? control.selectionStart : null;
  const end = typeof control.selectionEnd === 'number' ? control.selectionEnd : null;
  if (start === null || end === null || start === end) {
    return false;
  }

  const nextValue = `${control.value.slice(0, start)}${replacement}${control.value.slice(end)}`;
  const cursor = start + (cursorOffset ?? replacement.length);
  if (isEditorControl(control)) {
    return control.replaceValue(nextValue, { start: cursor, end: cursor, focus: true });
  }
  setTextControlValue(control, nextValue);
  dispatchInputEvent(control);
  control.focus({ preventScroll: true });
  try {
    control.setSelectionRange(cursor, cursor);
  } catch (_error) {
    // Ignore selection restoration failures on unusual input types.
  }
  return true;
}


function getSelectedTextFromTextControl(control: TextSelectionControl) {
  const start = typeof control.selectionStart === 'number' ? control.selectionStart : null;
  const end = typeof control.selectionEnd === 'number' ? control.selectionEnd : null;
  if (start === null || end === null || start === end) {
    return '';
  }

  return control.value.slice(start, end);
}

export function autoConvertSelectedNumberText(target?: EventTarget | null) {
  const targetNode = target ?? null;
  let activeTarget: TextSelectionControl | null = getEditorControlFromTarget(targetNode);
  if (!activeTarget && targetNode instanceof Element && targetNode.closest(BABEL_TRANSCRIPT_ROW_SELECTOR)) return false;
  if (!activeTarget && isTextControl(targetNode)) activeTarget = targetNode;
  if (!activeTarget) {
    activeTarget = getEditorControlFromTarget(document.activeElement);
    if (!activeTarget && isTextControl(document.activeElement) &&
        !document.activeElement.closest(BABEL_TRANSCRIPT_ROW_SELECTOR)) activeTarget = document.activeElement;
  }

  if (activeTarget) {
    const selectedText = getSelectedTextFromTextControl(activeTarget);
    const replacement = buildAutoConvertedNumberText(selectedText);
    if (!replacement) {
      return false;
    }

    return replaceSelectionInTextControl(activeTarget, replacement);
  }

  return false;
}

export function convertSelectionWithDigit(target: EventTarget | null, digit: string) {
  const control = getEditorControlFromTarget(target) || (isTextControl(target) ? target : null);
  if (!control || !/^\d$/.test(digit)) {
    return false;
  }

  const selectedText = getSelectedTextFromTextControl(control);
  if (!selectedText || selectedText.trim().length === 0) {
    return false;
  }

  const replacement = `${digit} {СКАЗ: ${selectedText}}`;
  return replaceSelectionInTextControl(control, replacement, digit.length);
}
