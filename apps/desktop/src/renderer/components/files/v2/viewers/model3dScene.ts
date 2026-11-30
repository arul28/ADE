import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";

/**
 * The 3D viewer's three.js half: parse a model from bytes, frame it, and draw
 * it on demand. Only `Model3dViewer.tsx` imports this, and ViewerHost loads
 * that lazily, so three.js reaches the renderer the first time a 3D file
 * opens. Each format's loader is a further dynamic import.
 *
 * Bytes only, never a URL: the file is read through the chat's or the Files
 * tab's pinned API, so a model on another machine is read from there. The
 * renderer's CSP has no `blob:` or `data:` in `connect-src`, so nothing here
 * fetches: a glTF's buffers come from a map the caller filled, and textures
 * load as `<img>` (img-src allows `blob:`), never through `fetch`.
 *
 * Drawing happens only when something changes (a drag, a resize, an
 * animation frame while one plays): an idle model costs no GPU.
 */

export type Model3dFormat = "gltf" | "glb" | "fbx" | "usd" | "obj" | "stl";

/** The loader for a file's extension, or null for one DAEX cannot draw. */
export function model3dFormat(ext: string): Model3dFormat | null {
  switch (ext) {
    case "glb": return "glb";
    case "gltf": return "gltf";
    case "fbx": return "fbx";
    case "usdz":
    case "usd":
    case "usda":
    case "usdc": return "usd";
    case "obj": return "obj";
    case "stl": return "stl";
    default: return null;
  }
}

/** A glTF's external files, read ahead by the caller: buffers as bytes, images as blob URLs. */
export type GltfResources = {
  buffers: ReadonlyMap<string, ArrayBuffer>;
  images: ReadonlyMap<string, string>;
};

type Parsed = { root: THREE.Object3D; animations: THREE.AnimationClip[] };

async function parseModel(format: Model3dFormat, bytes: ArrayBuffer, resources: GltfResources | null): Promise<Parsed> {
  const manager = new THREE.LoadingManager();
  // A texture a model names by a relative path is a file this viewer read
  // ahead; any other URL is left as it is and fails quietly.
  manager.setURLModifier((url) => resources?.images.get(url) ?? url);
  if (format === "glb" || format === "gltf") {
    const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
    const loader = new GLTFLoader(manager);
    loader.register((parser: GLTFParser) => {
      // `<img>` textures, not ImageBitmapLoader's `fetch`, which the CSP blocks for blob URLs.
      parser.textureLoader = new THREE.TextureLoader(manager);
      // Buffers from the read-ahead map: nothing is fetched.
      const fileLoader = {
        load(url: string, onLoad: (data: ArrayBuffer) => void, _progress?: unknown, onError?: (error: unknown) => void) {
          const buffer = resources?.buffers.get(url);
          if (buffer) queueMicrotask(() => onLoad(buffer));
          else queueMicrotask(() => onError?.(new Error(`Missing ${url}`)));
        },
        setRequestHeader() { return fileLoader; },
        setResponseType() { return fileLoader; },
        setWithCredentials() { return fileLoader; },
      };
      parser.fileLoader = fileLoader as unknown as GLTFParser["fileLoader"];
      return { name: "daex_local_resources" };
    });
    const gltf = await loader.parseAsync(format === "gltf" ? new TextDecoder().decode(bytes) : bytes, "");
    return { root: gltf.scene, animations: gltf.animations ?? [] };
  }
  if (format === "fbx") {
    const { FBXLoader } = await import("three/examples/jsm/loaders/FBXLoader.js");
    const group = new FBXLoader(manager).parse(bytes, "");
    return { root: group, animations: group.animations ?? [] };
  }
  if (format === "usd") {
    const { USDLoader } = await import("three/examples/jsm/loaders/USDLoader.js");
    return { root: new USDLoader(manager).parse(bytes, ""), animations: [] };
  }
  if (format === "obj") {
    const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
    return { root: new OBJLoader(manager).parse(new TextDecoder().decode(bytes)), animations: [] };
  }
  const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
  const geometry = new STLLoader(manager).parse(bytes);
  const material = new THREE.MeshStandardMaterial({ color: 0xb8bcc8, roughness: 0.55, metalness: 0.1 });
  return { root: new THREE.Mesh(geometry, material), animations: [] };
}

export type Model3dStats = { triangles: number; meshes: number; animations: number };

export type Model3dStage = {
  stats: Model3dStats;
  resetView(): void;
  setPlaying(playing: boolean): void;
  dispose(): void;
};

function countStats(root: THREE.Object3D, animations: number): Model3dStats {
  let triangles = 0;
  let meshes = 0;
  root.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    meshes += 1;
    const geometry = mesh.geometry;
    const count = geometry.index ? geometry.index.count : geometry.attributes.position?.count ?? 0;
    triangles += Math.floor(count / 3);
  });
  return { triangles, meshes, animations };
}

function disposeTree(root: THREE.Object3D): void {
  root.traverse((node) => {
    const mesh = node as THREE.Mesh;
    mesh.geometry?.dispose?.();
    const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const material of materials) {
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) value.dispose();
      }
      material.dispose();
    }
  });
}

/** Parse the model and put it on `canvas`, framed. Rejects with the loader's error. */
export async function mountModel3d(args: {
  canvas: HTMLCanvasElement;
  container: HTMLElement;
  format: Model3dFormat;
  bytes: ArrayBuffer;
  resources: GltfResources | null;
}): Promise<Model3dStage> {
  const parsed = await parseModel(args.format, args.bytes, args.resources);
  const renderer = new THREE.WebGLRenderer({ canvas: args.canvas, antialias: true, alpha: true, powerPreference: "low-power" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene();
  // A neutral studio light, so PBR materials (most generated models) are not black.
  const pmrem = new THREE.PMREMGenerator(renderer);
  const environment = new RoomEnvironment();
  scene.environment = pmrem.fromScene(environment, 0.04).texture;
  environment.dispose();
  pmrem.dispose();
  const key = new THREE.DirectionalLight(0xffffff, 1.1);
  key.position.set(3, 5, 4);
  scene.add(key, new THREE.HemisphereLight(0xffffff, 0x30343c, 0.45));
  scene.add(parsed.root);

  const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
  const controls = new OrbitControls(camera, args.canvas);
  controls.enableDamping = false;

  const render = () => renderer.render(scene, camera);

  const frame = () => {
    const box = new THREE.Box3().setFromObject(parsed.root);
    const sphere = box.isEmpty() ? new THREE.Sphere(new THREE.Vector3(), 1) : box.getBoundingSphere(new THREE.Sphere());
    const radius = Math.max(sphere.radius, 1e-3);
    const distance = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2));
    camera.near = Math.max(distance / 1000, 1e-4);
    camera.far = distance * 100;
    camera.position.copy(sphere.center).add(new THREE.Vector3(0.6, 0.45, 1).normalize().multiplyScalar(distance * 1.1));
    camera.updateProjectionMatrix();
    controls.target.copy(sphere.center);
    controls.update();
  };

  const resize = () => {
    const width = Math.max(1, args.container.clientWidth);
    const height = Math.max(1, args.container.clientHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    render();
  };

  frame();
  resize();
  controls.addEventListener("change", render);
  const observer = new ResizeObserver(resize);
  observer.observe(args.container);

  // Animations play only on request, and stop drawing when paused.
  const mixer = parsed.animations.length ? new THREE.AnimationMixer(parsed.root) : null;
  if (mixer) for (const clip of parsed.animations) mixer.clipAction(clip).play();
  const clock = new THREE.Clock(false);
  let raf = 0;
  const tick = () => {
    mixer?.update(clock.getDelta());
    render();
    raf = requestAnimationFrame(tick);
  };

  return {
    stats: countStats(parsed.root, parsed.animations.length),
    resetView() {
      frame();
      render();
    },
    setPlaying(playing) {
      if (!mixer) return;
      cancelAnimationFrame(raf);
      raf = 0;
      if (playing) {
        clock.start();
        raf = requestAnimationFrame(tick);
      } else {
        clock.stop();
      }
    },
    dispose() {
      cancelAnimationFrame(raf);
      observer.disconnect();
      controls.removeEventListener("change", render);
      controls.dispose();
      mixer?.stopAllAction();
      disposeTree(parsed.root);
      scene.environment?.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
