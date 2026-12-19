/**
 * English UI strings (§14, #13).
 *
 * `nutrient` is the lookup §5 keeps out of the registry on purpose: ids are
 * language-neutral, labels are localized. The `satisfies` makes that a compile
 * error rather than a missing string — adding a nutrient to the registry without
 * naming it here fails type-check.
 */
import type { NutrientKey } from '../data/nutrients'

export const en = {
  nutrient: {
    // Sentence case, and the regulation's own wording for the nutrients it
    // names (Annex XIII, #56) — "Saturates" rather than "Saturated fat",
    // "Folic acid" rather than "Folate".
    energy: 'Energy',
    fat: 'Fat',
    saturates: 'Saturates',
    carbohydrate: 'Carbohydrate',
    sugars: 'Sugars',
    protein: 'Protein',
    salt: 'Salt',
    vitaminA: 'Vitamin A',
    vitaminD: 'Vitamin D',
    vitaminE: 'Vitamin E',
    vitaminK: 'Vitamin K',
    vitaminC: 'Vitamin C',
    thiamin: 'Thiamin',
    riboflavin: 'Riboflavin',
    niacin: 'Niacin',
    vitaminB6: 'Vitamin B6',
    folicAcid: 'Folic acid',
    vitaminB12: 'Vitamin B12',
    biotin: 'Biotin',
    pantothenicAcid: 'Pantothenic acid',
    potassium: 'Potassium',
    chloride: 'Chloride',
    calcium: 'Calcium',
    phosphorus: 'Phosphorus',
    magnesium: 'Magnesium',
    iron: 'Iron',
    zinc: 'Zinc',
    copper: 'Copper',
    manganese: 'Manganese',
    fluoride: 'Fluoride',
    selenium: 'Selenium',
    chromium: 'Chromium',
    molybdenum: 'Molybdenum',
    iodine: 'Iodine',
  } satisfies Record<NutrientKey, string>,
  /** The barcode step on the Log page (#173). */
  scanner: {
    option: 'A food with a barcode',
    optionDetail: 'Scan it, or use a photo of it',
    videoLabel: 'Camera view for scanning a barcode',
    hint: 'Hold the barcode inside the frame. It is read as soon as it is sharp.',
    status: {
      idle: 'The camera is off.',
      starting: 'Starting the camera…',
      scanning: 'Looking for a barcode…',
      reading: 'Reading the photo…',
      decoded: 'Found {format} barcode {value}.',
    },
    error: {
      insecure:
        'The camera only works over a secure (https) connection, and this page is not using one. Use a photo instead.',
      unsupported: 'This browser cannot use the camera here. Use a photo instead.',
      denied:
        'Camera access is not allowed. Allow it in the browser’s site settings and try again, or use a photo instead.',
      'no-camera': 'No camera was found. Use a photo instead.',
      'stream-failed':
        'The camera would not start. Another app may be using it — close it and try again, or use a photo instead.',
      decoder: 'The barcode reader could not be loaded. Try again, or enter the food by hand.',
      'no-barcode':
        'No barcode could be read in that photo. Try one that is closer and sharp, or use the camera.',
    },
    barcode: 'Barcode',
    format: 'Format',
    startCamera: 'Start the camera',
    retryCamera: 'Try the camera again',
    photo: 'Take or choose a photo',
    scanAgain: 'Scan another',
    byHand: 'Enter the food by hand',
  },
}

/** The shape every other locale has to match, and what types `t()`'s keys. */
export type MessageSchema = typeof en
