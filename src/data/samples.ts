import { SampleProduct } from '../types/studio';

export const SAMPLE_PRODUCTS: SampleProduct[] = [
  {
    id: 'skincare-bottle',
    title: 'Botanical Amber Serum',
    category: 'Skincare · Glass',
    src: '/src/assets/images/sample_skincare_bottle_1795272237859.jpg',
    description:
      'Amber glass dropper bottle photographed on a sage-green studio sweep with a narrow wood edge along the base.',
    highlightNote: 'Tests CIELAB chroma cutout, edge defringe, and Shopify 3:4 framing',
    suggestedPrompts: [
      'Remove background and place on pure white with soft shadow, 3:4 Shopify',
      'Remove background, make transparent PNG, defringe edges and sharpen',
      'Remove background, warm stone backdrop, brighten 10% and add soft shadow',
    ],
  },
  {
    id: 'ceramic-mug',
    title: 'Stoneware Espresso Mug',
    category: 'Homeware · Ceramic',
    src: '/src/assets/images/sample_ceramic_mug_1795272257135.jpg',
    description:
      'Matte charcoal ceramic mug with an open handle loop on a flat warm-beige backdrop under slightly dim lighting.',
    highlightNote: 'Tests enclosed handle hole clearing, contrast lift, and 1:1 Amazon framing',
    suggestedPrompts: [
      'Remove background, clear inside handle, pure white 1:1 Amazon with soft shadow',
      'Remove background, make transparent, brighten 15%, increase contrast and sharpen',
      'Remove background, cool studio backdrop, despeckle dust and center',
    ],
  },
  {
    id: 'wireless-headphones',
    title: 'Aurora Over-Ear Headphones',
    category: 'Audio · Brushed Metal',
    src: '/src/assets/images/sample_headphones_studio_1795272237444.jpg',
    description:
      'Brushed aluminum and matte black wireless headphones against a cool blue-gray studio seamless backdrop.',
    highlightNote: 'Tests open headband arch cutout, crisp metallic unsharp mask, and 16:9 hero',
    suggestedPrompts: [
      'Remove background, pure white 1:1 square with soft grounding shadow and sharpen',
      'Remove background, transparent PNG, auto white balance and increase contrast',
      'Remove background, dark charcoal backdrop, sharpen details, 16:9 hero banner',
    ],
  },
  {
    id: 'suede-sneaker',
    title: 'Suede Runner Sneaker',
    category: 'Footwear · Suede & Leather',
    src: '/src/assets/images/sample_sneaker_sweep_1795272237557.jpg',
    description:
      'Sand suede and navy sneaker with a bright white midsole resting on a creased off-white paper sweep.',
    highlightNote: 'Tests white-sweep blowout, edge-barrier protection, and warm cast cleanup',
    suggestedPrompts: [
      'Make background pure white sweep, fix yellow cast, despeckle dust and sharpen',
      'Remove background with tolerance 18, pure white 1:1 Amazon with soft shadow',
      'Auto white balance, brighten 12%, increase contrast and crop 4:3',
    ],
  },
];
