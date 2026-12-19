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
  /** What follows a scan: the lookup, then logging what it found (#174). */
  scanResult: {
    looking: 'Looking up barcode {barcode}…',
    barcode: 'Barcode',
    per100g: 'Per 100 g',
    noData: 'No data',
    estimated: 'est.',
    estimatedLegend: 'est. — estimated by Open Food Facts from the ingredients',
    missing:
      'No data for {missing} of {tracked} tracked nutrients. They are logged as no data, never as zero.',
    eaten: 'Eaten',
    needsAmount: 'Needs an amount before it can be logged.',
    log: 'Log it',
    tryAgain: 'Try again',
    byHand: 'Enter it by hand',
    // Logging it would count as nothing eaten (§3).
    allUnknown:
      'No nutrition values are known for {name}, so it cannot be logged. Enter its values by hand; the food is saved with this barcode.',
    notFound:
      'Open Food Facts has no product with this barcode, so it cannot be logged. Enter it by hand; the food is saved with this barcode, so the next scan finds it.',
    /** Nothing cached, and OFF could not be asked or understood. */
    failure: {
      offline:
        'You are offline, and this barcode is not saved on this device. Try again when you are online, or enter the food by hand.',
      'rate-limited':
        'Open Food Facts allows only a few lookups a minute, and they are used up. Try again after {time}, or enter the food by hand.',
      'network-error':
        'Open Food Facts could not be reached. Check the connection and try again, or enter the food by hand.',
      rejected:
        'Open Food Facts refused the lookup (HTTP {status}). Try again later, or enter the food by hand.',
      'invalid-response':
        'Open Food Facts sent an answer that could not be read. Try again, or enter the food by hand.',
      error: 'The lookup failed on this device. Try again, or enter the food by hand.',
    },
    /** A food was found, but some of its values could not be fetched now. */
    incomplete: {
      offline:
        'Some values could not be fetched while offline. Scanning it again online fills them.',
      'rate-limited':
        'Some values could not be fetched: the lookup limit is used up until {time}. Scanning it again after that fills them.',
      'network-error':
        'Some values could not be fetched: Open Food Facts could not be reached. A later scan asks again.',
      rejected:
        'Some values could not be fetched: Open Food Facts refused the lookup (HTTP {status}). A later scan asks again.',
      'invalid-response':
        'Some values could not be fetched: Open Food Facts sent an answer that could not be read. A later scan asks again.',
      'unreadable-nutrition':
        'Open Food Facts states this product’s nutrition in a form the app cannot read, such as per serving or as prepared, so its values are missing.',
    },
    // In pieces around the two links: `t` returns text, and the notice's links
    // sit mid-sentence (ODbL §4.3, #78).
    attribution: {
      before: 'Contains information from ',
      off: 'Open Food Facts',
      middle: ', available under the ',
      odbl: 'Open Database License (ODbL)',
      after: '.',
    },
  },
  /**
   * Where the figures come from, and the notice each source asks for (#78). In
   * pieces around the links, like the scan step's notice; see data-sources.ts.
   */
  dataSources: {
    footer: {
      heading: 'Sources',
      before: 'Full notices and citations are in ',
      settings: 'Settings',
      after: '.',
    },
    settings: {
      heading: 'Data sources',
      intro:
        'Everything the app uses to work out and compare your figures, with the notice each source asks for. The Day and Evaluation pages name only the sources behind the figures they show.',
    },
    off: {
      name: 'Open Food Facts',
      // ODbL §4.3's notice (#21).
      notice: {
        before: 'Contains information from ',
        off: 'Open Food Facts',
        middle: ', which is made available under the ',
        odbl: 'Open Database License (ODbL)',
        after: '.',
      },
      contents: {
        before: 'Individual contents of the database are available under the ',
        dbcl: 'Database Contents License (DbCL)',
        after: '. © Open Food Facts contributors.',
      },
      use: 'Used for the nutrient values of foods found by scanning a barcode.',
    },
    efsa: {
      name: 'European Food Safety Authority (EFSA)',
      short: {
        before: 'Upper limits from EFSA, ',
        title: 'Overview on Tolerable Upper Intake Levels',
        after: ', Version 11 (August 2025).',
      },
      // The title as the document prints it (#17).
      full: {
        before: 'Upper limits are from the European Food Safety Authority (EFSA), ',
        title:
          'Overview on Tolerable Upper Intake Levels as derived by the Scientific Committee on Food (SCF) and the EFSA Panel on Dietetic Products, Nutrition and Allergies (NDA)',
        after: ', Version 11 (August 2025).',
      },
      permission:
        '© European Food Safety Authority, 2025. Reproduction is authorised provided the source is acknowledged.',
      use: 'The app uses the adult values that apply to total intake from all sources.',
    },
    eu1169: {
      name: 'Regulation (EU) No 1169/2011',
      // Honesty, not a licence: where a reference target comes from (§3).
      short: {
        before: 'Reference targets from ',
        title: 'Regulation (EU) No 1169/2011',
        after: ', Annex XIII.',
      },
      full: {
        before: 'Reference targets are the reference intakes in ',
        title: 'Regulation (EU) No 1169/2011',
        after: ', Annex XIII (OJ L 304, 22.11.2011, p. 61).',
      },
      use: 'They apply wherever you have not set a goal of your own. This is EU legislation rather than licensed data; it is named so that a reference target reads as the EU’s figure, not the app’s.',
    },
  },
}

/** The shape every other locale has to match, and what types `t()`'s keys. */
export type MessageSchema = typeof en
