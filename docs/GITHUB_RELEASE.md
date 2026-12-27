# Publier une release depuis GitHub

Le workflow [`release.yml`](../.github/workflows/release.yml) compile, signe et publie Lexena. Le dépôt étant public, les machines GitHub standard qu'il utilise sont gratuites.

## Mise en place (une seule fois)

### 1. Créer l'environnement `release`

À faire **avant** le premier lancement : sinon GitHub crée l'environnement sans protection.

Sur GitHub, **Settings → Environments → New environment**, nom `release`, puis :

- cocher **Required reviewers** et s'ajouter ; laisser **Prevent self-review** décoché ;
- dans **Deployment branches and tags**, choisir **Selected branches and tags** et ajouter `main`.

### 2. Ajouter la clé de signature et son mot de passe

Depuis la racine du dépôt, dans PowerShell :

```powershell
Get-Content src-tauri\private.key -Raw | gh secret set TAURI_SIGNING_PRIVATE_KEY --env release
```

```powershell
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD --env release
```

La seconde commande demande le mot de passe sans l'afficher.

### 3. Ajouter la configuration de production

`.env.production` n'est pas dans git. Ses trois valeurs sont publiques, car intégrées à l'application ; ce sont donc des variables, pas des secrets :

```powershell
gh variable set --env-file .env.production
```

### 4. Retirer l'ancienne clé du dépôt

Une fois un essai réussi, supprimer la copie accessible à tous les workflows. Celle de l'environnement `release` reste en place.

```powershell
gh secret delete TAURI_SIGNING_PRIVATE_KEY
```

## Publier

1. Pour une version stable, ajouter l'entrée `## [X.Y.Z]` dans `CHANGELOG.md` sur `main`.
2. **Actions → Release → Run workflow**, sur `main`. Saisir la version (`3.4.0`, ou `3.4.0-beta.1` pour le canal beta) et décocher **Trial run**.
3. À la fin de la compilation, approuver l'étape **Sign the update**. La publication suit immédiatement.
4. Ouvrir la pull request proposée dans le résumé du workflow et la fusionner. Elle ramène le numéro de version et `releases.json` sur `main`, qui est protégée.

**Trial run** est coché par défaut : tout est compilé et signé, rien n'est publié. Les fichiers obtenus restent téléchargeables 3 jours sur la page du workflow.

## Étapes

| Étape | Rôle | Accès à la clé |
| --- | --- | --- |
| `prepare` | Vérifie la version, la branche et le changelog | Non |
| `build` | Tests frontend, compilation Windows avec Vulkan, recherche de secrets | Non |
| `sign` | Signe l'installeur et vérifie la signature avec la clé publique de l'application | Oui, après approbation |
| `publish` | Crée le tag, la release et les manifestes de mise à jour | Non |

## En cas d'échec

- **Avant `publish`** : rien n'est publié. Corriger, puis relancer le workflow.
- **Pendant `publish`** : utiliser **Re-run failed jobs**, qui reprend le tag et la release déjà créés.
- **« signed with a different key »** : la clé enregistrée sur GitHub n'est pas celle de l'application. Refaire l'étape 2 de la mise en place.
- **GitHub indisponible** : `scripts/make-release.ps1` permet toujours de publier depuis un PC. Après une release faite sur GitHub, fusionner d'abord sa pull request.
