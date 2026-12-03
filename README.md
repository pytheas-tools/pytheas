# Pytheas

Pytheas est un outil de revue de code. Sa CLI analyse les sources JavaScript, TypeScript, Java et HTML et génère une interface web statique. Tu peux explorer les dépendances, suivre un appel à partir d’un point d’entrée et consigner ta progression.

## Lancer une revue

Avec Node.js 22 ou supérieur, lance cette commande depuis le projet à analyser.

```sh
npx --package='github:pytheas-tools/pytheas#pytheas-reloaded' -- pytheas review ./src
```

Depuis un clone de Pytheas, tu peux aussi installer la commande en local avec `npm ci` puis `npm link`. Place-toi ensuite dans le projet à analyser.

```sh
pytheas review ./src
```

Ouvre l’URL locale affichée dans le terminal. Le serveur utilise le port 4173 par défaut et essaie le port suivant s’il est occupé. Sans `--out`, la revue est écrite dans `dist/` sur le port 4173 et dans `dist/<port>/` sur les autres ports. Arrête le serveur avec Ctrl+C.

### Choisir les sources

Tu peux réunir plusieurs dossiers dans une seule carte. Répète `--exclude` pour ignorer des sous-dossiers. Les chemins préfixés par `./` ou `../` sont d’abord résolus depuis le dossier courant. Si ce chemin ne désigne pas un sous-dossier des sources, Pytheas essaie depuis l’ancêtre commun des sources. Un chemin relatif comme `test` est directement résolu depuis cet ancêtre, ou depuis le dossier analysé quand il n’y en a qu’un.

```sh
pytheas review ./src --exclude ./src/test
pytheas review ./src ./shared --exclude src/generated --exclude shared/fixtures
```

### Générer et servir séparément

```sh
pytheas build ./src --out ./code-review
pytheas serve ./code-review --port 4180
```

Les commandes `pytheas review --help`, `pytheas build --help` et `pytheas serve --help` affichent les options disponibles.

## Explorer le code

- **Architecture** affiche les dossiers, les fichiers et leurs dépendances. Sélectionne un dossier ou un fichier pour mettre ses liens en évidence et consulter ses dépendances et usages dans le volet droit.
- **Entrées** permet de partir d’un événement, d’une interaction DOM ou d’une route HTTP détectés. Pour Java, tu peux aussi partir d’une méthode `main` ou d’une route Spring dont le chemin est déclaré en clair.
- **Code** permet d’ouvrir directement un fichier, une classe, une fonction ou une méthode. Dans un parcours, zoome pour passer des fichiers aux symboles puis aux extraits de code, ou ouvre **Liste** pour parcourir les liens indexés. Le curseur **Angle**, près des boutons de zoom, règle l’inclinaison de la carte.
- **Revue** permet de noter ce que tu as compris, ce qu’il reste à analyser et tes questions. **Journal** rassemble ces annotations.

La progression est stockée dans le navigateur, par origine et par identifiant de projet. Pour retrouver tes notes après une nouvelle analyse, conserve la même URL locale et le même identifiant `--id` si tu en as défini un.

### Organiser la revue par zone

Avec `--zones zones.json`, tu peux filtrer l’explorateur par zone. Une zone a un `name` et au moins un filtre. `files` accepte des chemins relatifs ou des préfixes de dossier. `entries` accepte des termes recherchés dans les points d’entrée. Un élément appartient à la zone s’il correspond à l’un des filtres.

```json
[
  { "name": "Catalogue", "files": ["catalogue/"], "entries": ["/catalogue"] }
]
```

## Périmètre de l’analyse

Pytheas lit les sources sans les exécuter. Les liens reposent sur les déclarations, imports et types disponibles. Certains appels dynamiques ou externes s’arrêtent au site d’appel. Les rapports contiennent le texte intégral des fichiers analysés.
