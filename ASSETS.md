# Assets

All CC0 (public domain). Nothing here needs attribution; credit is given anyway.

| File | Source | Licence |
|---|---|---|
| `static/models/people/male.*`, `female.*`, `Hair_*.gltf/.bin`, `skin_*.jpg`, `hair*.jpg`, `eye.jpg` | Universal Base Characters [Standard] by Quaternius, https://quaternius.itch.io/universal-base-characters (`Base Characters/Godot - UE/Superhero_Male_FullBody`, `Superhero_Female_FullBody`, `Hairstyles/`; textures converted from PNG to JPEG) | CC0, `License_Standard.txt` in the zip |
| `static/models/people/anims.glb` | Universal Animation Library [Standard] by Quaternius, https://opengameart.org/sites/default/files/universal_animation_librarystandard.zip (the mannequin glb, used for its 46 clips only) | CC0, `License.txt` in the zip |

The two packs share one rig under different bone names (`DEF-upper_arm.L` = `upperarm_l`); `actors.js` renames the clip
tracks at load. The free pack has only the two athletic bodies in underwear and no outfits: clothes are painted over the
skin in the shader by bone region, guns are boxes. The library has no kick and no get-up clip (a cross punch and the
fall played backwards stand in).

Vendored code (MIT, same three.js release r170 as `three.module.min.js`):
`static/vendor/addons/GLTFLoader.js` (its BufferGeometryUtils import repointed to the sibling file) and `SkeletonUtils.js`,
from https://github.com/mrdoob/three.js/tree/r170/examples/jsm.

## Cars

| File | Source | Licence |
|---|---|---|
| `static/models/cars/sedan.glb`, `sedan-sports.glb`, `suv.glb`, `police.glb`, `Textures/colormap.png` | Kenney Car Kit 3.1 by Kenney, https://kenney.nl/assets/car-kit (`Models/GLB format/`) | CC0, `License.txt` in the kit |

Sim type to model: `sedan` = `sedan.glb`, `sport` = `sedan-sports.glb`, `suv` = `suv.glb`; every fourth sedan by id
(`car4`, `car8`, ...) is `police.glb`, fitted to the sedan collider. The four models share the one colour atlas.

The motorbike, speedboat and helicopter (`static/vehicles.js`) use no asset files: they are built from three.js
primitives in code, so there is nothing to license.
