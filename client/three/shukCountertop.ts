import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const MODEL_URLS = {
  wrap: new URL('./assets/shuk/shawarma-wrap.glb', import.meta.url).href,
  cuttingBoard: new URL('./assets/shuk/wooden-cutting-board.glb', import.meta.url).href,
  pot: new URL('./assets/shuk/ceramic-pot.glb', import.meta.url).href,
  bowl: new URL('./assets/shuk/wooden-bowl.glb', import.meta.url).href,
  lemon: new URL('./assets/shuk/lemon.glb', import.meta.url).href,
  onion: new URL('./assets/shuk/yellow-onion.glb', import.meta.url).href,
};

function fitProp(model: THREE.Group, footprint: number, roll = 0) {
  model.rotation.z = roll;
  const { min, max } = new THREE.Box3().setFromObject(model);
  const scale = footprint / Math.max(max.x - min.x, max.z - min.z);
  model.scale.setScalar(scale);
  model.position.set(
    -(min.x + max.x) * scale * 0.5,
    -min.y * scale,
    -(min.z + max.z) * scale * 0.5,
  );
  model.traverse((object) => {
    if (object instanceof THREE.Mesh) {
      object.castShadow = true;
      object.receiveShadow = true;
    }
  });
  return { group: new THREE.Group().add(model), height: (max.y - min.y) * scale };
}

function createMenuCard(): THREE.Mesh {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffedcc';
  ctx.fillRect(0, 0, 512, 256);
  ctx.strokeStyle = '#203f62';
  ctx.lineWidth = 7;
  ctx.strokeRect(13, 13, 486, 230);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.direction = 'rtl';
  ctx.fillStyle = '#203f62';
  ctx.font = 'bold 89px sans-serif';
  ctx.fillText('שווארמה', 256, 88, 468);
  ctx.strokeStyle = '#9d2f21';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(67, 144);
  ctx.lineTo(445, 144);
  ctx.stroke();
  ctx.fillStyle = '#9d2f21';
  ctx.font = 'bold 50px sans-serif';
  ctx.fillText('טרי מהשוק', 256, 190, 430);

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  const card = new THREE.Mesh(
    new THREE.PlaneGeometry(2.15, 1.075),
    new THREE.MeshBasicMaterial({ map }),
  );
  card.rotation.set(-Math.PI / 2, 0, -0.12);
  return card;
}

function disposeResources(roots: Iterable<THREE.Object3D>): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const bitmaps = new Set<ImageBitmap>();
  for (const root of roots) {
    root.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      geometries.add(object.geometry);
      if (Array.isArray(object.material)) {
        for (const material of object.material) materials.add(material);
      } else {
        materials.add(object.material);
      }
    });
  }
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value instanceof THREE.Texture) textures.add(value);
    }
    material.dispose();
  }
  for (const texture of textures) {
    if (typeof ImageBitmap !== 'undefined' && texture.image instanceof ImageBitmap) {
      bitmaps.add(texture.image);
    }
    texture.dispose();
  }
  for (const bitmap of bitmaps) bitmap.close();
}

export class ShukCountertop {
  public readonly group = new THREE.Group();

  private readonly roots: THREE.Object3D[] = [];
  private disposed = false;

  constructor(private readonly surfaceY: number) {
    this.group.name = 'Shuk countertop';
    const card = createMenuCard();
    card.position.set(-7.25, surfaceY + 0.012, 11.65);
    this.roots.push(card);
    this.group.add(card);
    void this.populate(new GLTFLoader());
  }

  private async loadModel(loader: GLTFLoader, url: string): Promise<THREE.Group | null> {
    try {
      const { scene } = await loader.loadAsync(url);
      if (this.disposed) {
        disposeResources([scene]);
        return null;
      }
      this.roots.push(scene);
      return scene;
    } catch (error) {
      if (!this.disposed) console.warn('Unable to load a shuk countertop model:', url, error);
      return null;
    }
  }

  private async populate(loader: GLTFLoader): Promise<void> {
    const [wrap, cuttingBoard, pot, bowl, lemon, onion] = await Promise.all([
      this.loadModel(loader, MODEL_URLS.wrap),
      this.loadModel(loader, MODEL_URLS.cuttingBoard),
      this.loadModel(loader, MODEL_URLS.pot),
      this.loadModel(loader, MODEL_URLS.bowl),
      this.loadModel(loader, MODEL_URLS.lemon),
      this.loadModel(loader, MODEL_URLS.onion),
    ]);
    if (this.disposed) return;

    // The rim starts beyond the tile ring and the taller pot stays at its back.
    const prepX = -4.3;
    const prepZ = 11.12;
    const prep = cuttingBoard && fitProp(cuttingBoard, 3.32);
    if (prep) this.place(prep.group, prepX, prepZ);
    if (wrap) {
      const { group } = fitProp(wrap, 2.28);
      this.place(group, prepX - 0.3, prepZ, 1.1, prep?.height ?? 0);
    }
    if (pot) {
      const { group } = fitProp(pot, 2.35);
      this.place(group, -3.65, -11.27, 0.3);
    }

    const bowlX = -11.33;
    const bowlZ = 2.75;
    const bowlProp = bowl && fitProp(bowl, 2.42);
    if (bowlProp) this.place(bowlProp.group, bowlX, bowlZ, -0.16);
    if (lemon) {
      const { group } = fitProp(lemon, 0.83, Math.PI / 2);
      const floor = bowlProp ? bowlProp.height * 0.34 : 0;
      this.place(group, bowlX - 0.37, bowlZ + 0.16, 0.25, floor);
      this.place(group.clone(), bowlX + 0.39, bowlZ - 0.17, -0.9, floor);
      this.place(group.clone(), bowlX + 0.14, bowlZ + 1.57, 1.9);
    }
    if (onion) {
      const { group } = fitProp(onion, 0.69);
      this.place(group, prepX + 1.13, prepZ - 0.49, 0.4, prep?.height ?? 0);
      this.place(group.clone(), 11.04, -3.57, -0.8);
      this.place(group.clone(), 11.72, -4.12, 1.5);
    }
  }

  private place(prop: THREE.Group, x: number, z: number, yaw = 0, lift = 0): void {
    prop.position.set(x, this.surfaceY + lift, z);
    prop.rotation.y = yaw;
    this.group.add(prop);
  }

  public dispose(): void {
    this.disposed = true;
    this.group.removeFromParent();
    this.group.clear();
    disposeResources(this.roots);
    this.roots.length = 0;
  }
}
