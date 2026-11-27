# Assets

All CC0 (public domain). Nothing here needs attribution; credit is given anyway.

| File | Source | Licence |
|---|---|---|
| `static/models/Rogue.glb`, `Barbarian.glb` | KayKit Adventurers Character Pack 1.0 by Kay Lousberg, https://github.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0 (`addons/kaykit_character_pack_adventures/Characters/gltf/`) | CC0, `LICENSE.txt` in that repo |
| `static/models/Mannequin_Medium.glb` | KayKit Character Animations 1.1 by Kay Lousberg (the pack's mannequin), taken from the mirror https://github.com/NoLimitNexus/game-models (`tools/reference/Mannequin_Medium.glb`); that repo's `licenses/kaykit-character-animations.txt` states CC0 for the pack | CC0 |

The Rogue and Barbarian files carry their own 76 clips (Rig_Medium skeleton); the mannequin has none and plays the Rogue's.
Weapon meshes baked into the characters (knife, crossbow, axe) are hidden at runtime.

Vendored code (MIT, same three.js release r170 as `three.module.min.js`):
`static/vendor/addons/GLTFLoader.js` (its BufferGeometryUtils import repointed to the sibling file) and `SkeletonUtils.js`,
from https://github.com/mrdoob/three.js/tree/r170/examples/jsm.

## Cars

| File | Source | Licence |
|---|---|---|
| `static/models/cars/sedan.glb`, `sedan-sports.glb`, `suv.glb`, `police.glb`, `Textures/colormap.png` | Kenney Car Kit 3.1 by Kenney, https://kenney.nl/assets/car-kit (`Models/GLB format/`) | CC0, `License.txt` in the kit |

Sim type to model: `sedan` = `sedan.glb`, `sport` = `sedan-sports.glb`, `suv` = `suv.glb`; every fourth sedan by id
(`car4`, `car8`, ...) is `police.glb`, fitted to the sedan collider. The four models share the one colour atlas.
