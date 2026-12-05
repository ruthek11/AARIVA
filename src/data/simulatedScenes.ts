import type { VisionMode } from '../utils/assistLogic';

export interface SimulatedScene {
  id: string;
  label: string;
  recommendedMode: VisionMode;
  defaultDistanceMm: number;
  imageSrc: string;
  alt: string;
  description: string;
  supportsPanDrift: boolean;
  /** Optional top/bottom crop fraction [0..1] to remove framing artifacts from POV photo */
  cropTopRatio: number;
}

export const SIMULATED_SCENES: SimulatedScene[] = [
  {
    id: 'tactile-sidewalk',
    label: 'Tactile Sidewalk',
    recommendedMode: 'navigation',
    defaultDistanceMm: 1680,
    imageSrc: '/src/assets/images/sim_tactile_sidewalk_1796478480418.jpg',
    alt: 'Urban sidewalk with bright yellow ribbed tactile paving tiles running straight ahead',
    description: 'Clear walkway with yellow ribbed tactile guide tiles and pedestrians ahead.',
    supportsPanDrift: true,
    cropTopRatio: 0,
  },
  {
    id: 'obstacle-scooter',
    label: 'Blocked Path',
    recommendedMode: 'navigation',
    defaultDistanceMm: 620,
    imageSrc: '/src/assets/images/sim_obstacle_scooter_1796478483316.jpg',
    alt: 'Yellow tactile paving strip blocked by a parked black scooter and orange traffic cone',
    description: 'Parked scooter and orange safety cone directly blocking tactile strip (<800 mm).',
    supportsPanDrift: true,
    cropTopRatio: 0.27,
  },
  {
    id: 'street-sign',
    label: 'Sign Reading',
    recommendedMode: 'reading',
    defaultDistanceMm: 1450,
    imageSrc: '/src/assets/images/sim_street_sign_reading_1796478480731.jpg',
    alt: 'Pharmacy entrance sign reading PHARMACY OPEN 8AM TO 9PM and EXIT PLATFORM 2',
    description: 'High-contrast pharmacy hours and transit platform signage for OCR testing.',
    supportsPanDrift: false,
    cropTopRatio: 0,
  },
  {
    id: 'transit-lobby',
    label: 'Building Lobby',
    recommendedMode: 'surroundings',
    defaultDistanceMm: 2240,
    imageSrc: '/src/assets/images/sim_lobby_surroundings_1796478484027.jpg',
    alt: 'Modern transit lobby with curved oak reception desk, glass entrance doors, and wooden bench',
    description: 'Indoor transit concourse with reception desk, benches, and sliding exit doors.',
    supportsPanDrift: false,
    cropTopRatio: 0,
  },
];
