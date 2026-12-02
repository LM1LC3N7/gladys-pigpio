// -----------------------------------------------------------------------------
// Every text shown to the user, in French and English. A text shown in the
// Configuration screen is a { en, fr } object; device and feature names follow
// the "Language of the names" option. No raw value typed by the user (an
// invalid address, a GPIO list) is ever shown back: it is only counted.
// -----------------------------------------------------------------------------

import { LIMITS } from './constants.js';

const t = (fr, en) => ({ fr, en });

const cut = (text) => (text.length > LIMITS.status ? `${text.slice(0, LIMITS.status - 1)}…` : text);

export const pick = (text, language) => text[language === 'en' ? 'en' : 'fr'];

export const T = {
  // Configuration.
  noHost: t(
    'Indiquez l’adresse IP du Raspberry Pi qui fait tourner pigpiod.',
    'Enter the IP address of the Raspberry Pi running pigpiod.',
  ),
  hostInvalid: t(
    'Adresse invalide : indiquez une adresse IP ou un nom d’hôte, avec « :port » seulement s’il n’est pas 8888.',
    'Invalid address: enter an IP address or a host name, with ":port" only if it is not 8888.',
  ),
  gpioTwice: t(
    'Une même broche GPIO figure dans deux listes : chaque broche ne peut avoir qu’un rôle.',
    'One GPIO is in two lists: each GPIO can have one role only.',
  ),
  noGpio: t(
    'Aucune broche GPIO listée : indiquez au moins une entrée ou une sortie (numéros BCM 2 à 27).',
    'No GPIO listed: enter at least one input or output (BCM numbers 2 to 27).',
  ),
  ignored: (count) =>
    t(
      `${count} valeur(s) ignorée(s) dans les listes de broches (numéros BCM 2 à 27, « actif à l’état bas » pour une sortie seulement)`,
      `${count} value(s) ignored in the GPIO lists (BCM numbers 2 to 27, "active low" for an output only)`,
    ),
  configLoading: t('Configuration pas encore lue.', 'Configuration not read yet.'),
  configUnreadable: (ms) =>
    t(
      `Configuration illisible depuis Gladys, nouvel essai dans ${Math.round(ms / 1000)} s.`,
      `Configuration unreadable from Gladys, trying again in ${Math.round(ms / 1000)} s.`,
    ),
  dataUnreadable: t(
    '/data illisible : impulsions refusées, nouvelle lecture toutes les 10 s',
    '/data unreadable: pulses refused, read again every 10 s',
  ),

  // Status.
  connected: (key) => t(`Connecté à pigpiod (${key})`, `Connected to pigpiod (${key})`),
  unreachable: (key) =>
    t(
      `pigpiod injoignable sur ${key} : le service pigpiod tourne-t-il, et accepte-t-il cette adresse (option -n) ?`,
      `pigpiod unreachable at ${key}: is the pigpiod service running, and does it accept this address (option -n)?`,
    ),
  notPigpio: (key) =>
    t(
      `${key} ne répond pas comme pigpiod (mauvais port ?)`,
      `${key} does not answer like pigpiod (wrong port?)`,
    ),
  otherDevice: (seen, created) =>
    t(
      `Un autre Raspberry Pi répond à cette adresse (révision ${seen}, ${created} à la création de l’appareil) : états non publiés, commandes refusées sauf l’arrêt des sorties. Relancez une Découverte si c’est voulu.`,
      `Another Raspberry Pi answers at this address (revision ${seen}, ${created} when the device was created): states not published, commands refused except turning outputs off. Run a Discovery again if this is expected.`,
    ),
  pi5: t(
    'Raspberry Pi 5 : pigpio ne le prend pas en charge.',
    'Raspberry Pi 5: pigpio does not support it.',
  ),
  notifyDown: t(
    'notifications des entrées indisponibles : entrées lues à l’intervalle seulement',
    'input notifications unavailable: inputs read at the interval only',
  ),
  owed: (n) =>
    t(
      `${n} arrêt(s) de sortie non confirmé(s), renvoyé(s) jusqu’à confirmation`,
      `${n} output off(s) not confirmed, sent again until confirmed`,
    ),
  stopped: t('Intégration arrêtée.', 'Integration stopped.'),

  // Commands.
  unknownDevice: t('Appareil ou fonction inconnu.', 'Unknown device or feature.'),
  readOnly: t('Cette fonction est en lecture seule.', 'This feature is read only.'),
  badValue: t('Valeur refusée.', 'Value refused.'),
  notListed: t(
    'Cette broche n’est plus listée dans la configuration avec ce rôle : rien envoyé.',
    'This GPIO is no longer listed in the configuration with this role: nothing sent.',
  ),
  outputsOff: t(
    'Sorties non autorisées (option « Autoriser les sorties » décochée) : rien envoyé. L’arrêt reste possible.',
    'Outputs not allowed ("Allow the outputs" unchecked): nothing sent. Turning off stays possible.',
  ),
  stopping: t('Intégration en cours d’arrêt : rien envoyé.', 'Integration stopping: nothing sent.'),
  busy: t(
    'Trop de commandes en attente : rien envoyé.',
    'Too many commands waiting: nothing sent.',
  ),
  noTime: t(
    'Délai dépassé avant l’envoi : rien envoyé.',
    'Out of time before sending: nothing sent.',
  ),
  cancelledByOff: t(
    'Annulée par un arrêt plus récent de cette broche : rien envoyé.',
    'Cancelled by a later off of this GPIO: nothing sent.',
  ),
  identityUnknown: t(
    'Identité du Raspberry Pi non confirmée (relancez une Découverte) : rien envoyé.',
    'Raspberry Pi identity not confirmed (run a Discovery again): nothing sent.',
  ),
  systemPin: t(
    'Broche utilisée par une fonction du système (UART, I2C, SPI…) : rien envoyé.',
    'GPIO used by a function of the system (UART, I2C, SPI...): nothing sent.',
  ),
  altReason: t(
    'broche utilisée par une fonction du système (UART, I2C, SPI…)',
    'GPIO used by a function of the system (UART, I2C, SPI...)',
  ),
  inputReason: t(
    'broche en entrée, absente de la liste des sorties',
    'GPIO is an input, not in the outputs list',
  ),
  offAbandoned: (gpio, reason) =>
    t(
      `GPIO ${gpio} : arrêt abandonné, ${reason.fr}, rien écrit.`,
      `GPIO ${gpio}: off dropped, ${reason.en}, nothing written.`,
    ),
  offFollowUp: t(
    'Relecture de suivi d’un arrêt en cours sur cette broche : impulsion refusée, rien envoyé.',
    'A follow-up reading of an off of this GPIO is under way: pulse refused, nothing sent.',
  ),
  alreadyActive: t(
    'La sortie est déjà active : impulsion refusée, rien envoyé.',
    'The output is already active: pulse refused, nothing sent.',
  ),
  offPending: t(
    'Un arrêt de cette broche attend encore sa confirmation : impulsion refusée, rien envoyé.',
    'An off of this GPIO is still waiting for its confirmation: pulse refused, nothing sent.',
  ),
  dataNotKept: t(
    'Arrêt de fin d’impulsion non écrit dans /data : impulsion refusée, rien envoyé.',
    'End-of-pulse off not written in /data: pulse refused, nothing sent.',
  ),
  unreachableCmd: t('pigpiod injoignable : rien envoyé.', 'pigpiod unreachable: nothing sent.'),
  notPermitted: t(
    'pigpiod refuse d’écrire cette broche (option -x de pigpiod).',
    'pigpiod refuses to write this GPIO (pigpiod option -x).',
  ),
  deviceError: (code) =>
    t(
      `pigpiod a refusé la commande (erreur ${code}).`,
      `pigpiod refused the command (error ${code}).`,
    ),
  sentUnconfirmed: t('Envoyée, sans confirmation.', 'Sent, without confirmation.'),
  notApplied: t(
    'Envoyée, mais la relecture ne montre pas encore la valeur demandée.',
    'Sent, but the read back does not show the requested value yet.',
  ),
  onDone: t('Sortie activée (relue).', 'Output on (read back).'),
  pwmDone: (p) => t(`Rapport cyclique à ${p} % (relu).`, `Duty cycle at ${p}% (read back).`),
  pulseDone: (ms) => t(`Impulsion envoyée, arrêt dans ${ms} ms.`, `Pulse sent, off in ${ms} ms.`),
  offDone: t('Sortie arrêtée (relue).', 'Output off (read back).'),
  offSent: t(
    'Arrêt envoyé sans confirmation : renvoyé jusqu’à confirmation.',
    'Off sent without confirmation: sent again until confirmed.',
  ),
  offNotSent: t(
    'Arrêt pas encore envoyé (pigpiod injoignable) : renvoyé jusqu’à confirmation.',
    'Off not sent yet (pigpiod unreachable): sent again until confirmed.',
  ),
  testDone: (text) => text,

  // Names.
  device: { fr: (k) => `Raspberry Pi ${k}`, en: (k) => `Raspberry Pi ${k}` },
  input: { fr: (g) => `GPIO ${g} (entrée)`, en: (g) => `GPIO ${g} (input)` },
  switch: { fr: (g) => `GPIO ${g} (sortie)`, en: (g) => `GPIO ${g} (output)` },
  pwm: { fr: (g) => `GPIO ${g} (PWM)`, en: (g) => `GPIO ${g} (PWM)` },
  level: { fr: (g) => `GPIO ${g} (état)`, en: (g) => `GPIO ${g} (state)` },
  pulse: { fr: (g) => `GPIO ${g} : impulsion`, en: (g) => `GPIO ${g}: pulse` },
  release: { fr: (g) => `GPIO ${g} : arrêt`, en: (g) => `GPIO ${g}: off` },
};

/** Several texts in one line, bounded. */
export function join(parts) {
  return {
    fr: cut(parts.map((p) => p.fr).join(' · ')),
    en: cut(parts.map((p) => p.en).join(' · ')),
  };
}
