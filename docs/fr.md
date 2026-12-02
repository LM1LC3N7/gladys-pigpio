# pigpio (GPIO d’un Raspberry Pi)

Intégration externe pour Gladys Assistant (5.1.0 ou plus) : les broches GPIO d’un Raspberry Pi de votre réseau
local, par le service **pigpiod** et son interface socket documentée (port TCP 8888), sans compte.
**Non officielle, sans lien avec le projet pigpio ni avec Raspberry Pi Ltd. Elle n’a jamais été testée avec un
vrai appareil** : elle a été écrite d’après la documentation officielle de pigpio et testée sur un faux pigpiod.

## Ce qu’elle fait

- **Entrées** : chaque GPIO listé devient un capteur binaire (1 = niveau haut). Ses changements arrivent aussitôt
  dans Gladys (notifications de pigpiod) et peuvent déclencher des scènes. Les entrées sont seulement lues :
  l’intégration n’écrit ni leur mode ni leur tirage.
- **Sorties marche/arrêt** : interrupteurs (une lampe, un ventilateur).
- **Sorties PWM** : variateurs de 0 à 100 % (rapport cyclique, à la fréquence et la plage réglées dans pigpiod).
- **Sorties à impulsion** (portail, porte de garage) : un bouton « impulsion » (sortie active pendant la durée
  choisie, puis arrêtée par l’intégration), un bouton « arrêt » et l’état de la sortie. Jamais un interrupteur :
  une scène « tout allumer » ne peut pas les actionner.
- Tous les GPIO sont aussi relus à l’intervalle choisi (30 s par défaut).

## Sécurité

- pigpiod **n’a pas de mot de passe** : quiconque atteint son port peut piloter les GPIO. Gardez-le sur votre
  réseau local, jamais exposé à Internet, et limitez-le à l’adresse de Gladys (option `-n <adresse>` de pigpiod).
  L’option `-x` de pigpiod limite aussi les GPIO modifiables.
- Une broche que vous n’avez jamais listée n’est jamais écrite, pas même pour l’arrêter. Un arrêt encore dû
  (une impulsion coupée par un redémarrage) part même si vous avez retiré cette broche des listes depuis. Il suit
  la configuration actuelle : une broche devenue entrée n’est plus écrite (cet arrêt est abandonné), une sortie
  reçoit le niveau d’arrêt de son réglage « actives à l’état bas » actuel. Au démarrage, avant la lecture de la
  configuration, il part tel qu’il a été gardé. Avant d’écrire un arrêt, l’intégration lit le mode de la broche : en mode ALT (UART, I2C, SPI…), l’arrêt est abandonné sans rien écrire (journal et statut le disent, `/data` est mis à jour) ; en mode entrée, il est abandonné sans écrire seulement si la broche n’est plus dans la liste des sorties (une sortie configurée revenue en entrée après un redémarrage du Pi reçoit son niveau d’arrêt) ; si la lecture du mode échoue, l’arrêt est écrit quand même.
- **Les sorties sont désactivées par défaut** : tant que « Autoriser les sorties » n’est pas cochée, l’allumage,
  le PWM et les impulsions sont refusés et rien n’est envoyé. L’option est relue juste avant l’envoi.
- Avant chaque allumage, l’intégration relit la révision matérielle du Pi sur la même connexion : si un autre
  Raspberry Pi répond à l’adresse, rien n’est envoyé. Elle lit aussi le mode de la broche : un allumage n’est
  jamais envoyé sur une broche tenue par une fonction du système (UART 14/15, I2C 2/3, SPI 7 à 11 quand ces fonctions sont activées sur le Pi : mode ALT).
- **L’arrêt** (interrupteur à 0, PWM à 0, bouton « arrêt », fin d’impulsion) ne dépend ni de l’option, ni de
  l’identité, ni d’une lecture, ni même de la configuration (l’adresse et les sorties actives à l’état bas sont
  aussi gardées dans l’appareil, utilisées tant que l’adresse enregistrée est vide ou invalide). Il est refusé
  seulement si la broche n’est plus listée avec ce rôle (dans la configuration, ou à défaut dans l’appareil), si
  l’appareil est inconnu ou si la valeur est invalide. Il part sur sa propre connexion, est relu, réessayé dans
  les 250 ms, puis gardé (en mémoire et dans `/data`) et renvoyé (1 s, 2 s, 5 s, 10 s, 30 s, puis chaque minute)
  jusqu’à ce que la relecture le confirme, ainsi qu’à chaque lecture et à chaque démarrage, avant même la lecture
  de la configuration. Un allumage plus récent de la même broche, une fois envoyé, le remplace. Si un allumage
  parti juste avant est resté sans réponse, sa connexion est coupée net et l’arrêt confirmé est relu 5 s, 20 s
  puis 60 s plus tard, et réécrit si la sortie s’est rallumée. Un arrêt dû à une ancienne adresse (adresse changée
  depuis) reste renvoyé chaque minute jusqu’à confirmation et compté dans le statut.
- Une impulsion écrit son arrêt dans `/data` avant de partir : s’il n’a pas pu être écrit, rien n’est envoyé.
  Un redémarrage pendant une impulsion envoie l’arrêt au démarrage suivant. Une impulsion est refusée si la
  sortie est déjà active ou si un arrêt de cette broche attend encore sa confirmation.
- Pendant l’arrêt de l’intégration, chaque impulsion en cours est arrêtée (2 s au plus).
- Beaucoup de cartes relais sont **actives à l’état bas** : listez ces sorties dans « Sorties actives à l’état
  bas », leur arrêt sera alors le niveau haut.

## Préparer le Raspberry Pi

1. Installez pigpio et activez le service pigpiod (paquet `pigpio` de Raspberry Pi OS).
2. Limitez-le à Gladys : par exemple `pigpiod -n 192.168.1.10` (adresse de Gladys) dans la commande du service.
3. Donnez au Pi une adresse fixe (réservation DHCP) : l’adresse est son identité dans Gladys.
4. Réglez le tirage des entrées dans `/boot/firmware/config.txt` (par exemple `gpio=17=ip,pu`).

Le **Raspberry Pi 5** n’est pas pris en charge par pigpio.

## Configuration

| Champ                                  | Rôle                                                                   |
| -------------------------------------- | ---------------------------------------------------------------------- |
| Adresse du Raspberry Pi                | adresse IP ou nom ; `:port` seulement si pigpiod n’écoute pas sur 8888 |
| Entrées                                | numéros BCM (2 à 27) séparés par des virgules                          |
| Intervalle de lecture                  | 5 à 3600 s (30 par défaut)                                             |
| Autoriser les sorties                  | décochée par défaut                                                    |
| Sorties marche/arrêt, à impulsion, PWM | numéros BCM ; une broche n’a qu’un rôle                                |
| Sorties actives à l’état bas           | sorties allumées au niveau bas                                         |
| Durée de l’impulsion                   | 100 à 10000 ms (500 par défaut)                                        |

Enregistrez, lancez une **Découverte** et ajoutez l’appareil. Le bouton « Tester la connexion » relit le Pi
(au plus une fois toutes les 5 s). Après un changement des listes de broches, relancez une Découverte et
enregistrez de nouveau l’appareil.

## Limites

- Un seul Raspberry Pi par installation de l’intégration.
- Notifications seulement pour les GPIO 0 à 31 (tous ceux du connecteur) ; un capteur qui rebondit est publié au
  plus toutes les 250 ms par broche, son dernier niveau toujours compris.
