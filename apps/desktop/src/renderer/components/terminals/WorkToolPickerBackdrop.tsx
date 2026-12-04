import { useEffect, useMemo, useRef, useState } from "react";
import { selectEffectiveThemeId, useAppearanceStore, type ThemeId } from "../../state/appearanceStore";
import { resolveTheme, resolveThemeById, STYLESHEET_THEME_IDS } from "../../../shared/theme";
import { createBackdropRenderer, type BackdropRenderer } from "./workToolPickerBackdropRenderer";
import { acquireBackdropCanvas, returnBackdropCanvas } from "./backdropCanvasPool";
import { useActiveScene } from "../../scene/useScene";
import { backdropThemeFromScene, type ScenePalette } from "../../scene/scenePalette";
import { SceneImageLayer } from "../../scene/SceneImageLayer";
import type { ScenePreferences } from "../../scene/scenePreferences";

export {
  BACKDROP_FRAME_MS,
  BACKDROP_IDLE_FRAME_MS,
  BACKDROP_IDLE_FREEZE_MS,
  BACKDROP_MAX_DPR,
  BACKDROP_PIXEL_BUDGET,
  BACKDROP_RENDER_SCALE,
  backdropThemeFor,
  isSoftwareRenderer,
  resolveBackdropSize,
} from "./workToolPickerBackdropShader";
export type { WorkToolPickerBackdropTheme } from "./workToolPickerBackdropShader";

/**
 * The tools picker's backdrop: a slow violet mesh drifting behind the cards.
 *
 * Adapted from the 21st.dev Shader Builder "Mesh drift" background. Two things
 * are ours and neither is negotiable:
 *
 * 1. The colours are ADE's. They arrive as uniforms from `backdropThemeFor` in
 *    `workToolPickerBackdropShader.ts` — nothing in `FRAG` names a colour, so
 *    the same shader paints both themes and a token change is a one-line edit
 *    in that file rather than a hunt through GLSL.
 * 2. The budget. This is decoration on a page you land on constantly, sitting
 *    inside an Electron renderer that is also running a terminal, a browser
 *    view and a chat stream. It renders at DPR 1 and then at
 *    `BACKDROP_RENDER_SCALE` under that, never more than
 *    `BACKDROP_PIXEL_BUDGET` pixels, never faster than 30 fps — 12 while
 *    nothing is chasing the pointer, and nothing at all once
 *    `BACKDROP_IDLE_FREEZE_MS` has passed without one. It does not draw while
 *    the window is blurred, the document hidden, the canvas scrolled out of
 *    view, or the pointer's device cannot hover. Under
 *    `prefers-reduced-motion` it paints one frame and stops. Without WebGL — or
 *    with only a software rasteriser behind it — it is a static CSS gradient
 *    and no canvas at all.
 *
 * The static gradient is always painted first. Opening the pane must not wait
 * on a shader compile: CSS is the first frame, the canvas covers it once WebGL
 * has drawn, and `playing={false}` pauses the loop without dropping the last
 * frame so coming back to the picker is instant.
 *
 * This file is only the React shell: the shader, palettes and size policy live
 * in `workToolPickerBackdropShader.ts`, and the GL context, the rAF loop and
 * every listener that gates it live in `workToolPickerBackdropRenderer.ts`.
 */
export function WorkToolPickerBackdrop({
  theme,
  className,
  playing = true,
  clockOrigin,
  field,
  colors,
  untouchedScene,
}: {
  theme: ThemeId;
  /**
   * Paint the mesh from these colours instead of the theme or the scene (the
   * Account banner uses the profile picture's). Always a mesh, even on the
   * `plain` scene, since the colours are the point.
   */
  colors?: ScenePalette | null;
  className?: string;
  /** False keeps the last frame and stops the 30 fps loop. */
  playing?: boolean;
  /** Shared animation clock; see `createBackdropRenderer`. */
  clockOrigin?: number;
  /** `window`: draw this box's part of one window-sized field; see `createBackdropRenderer`. */
  field?: "window";
  /** The scene for a person who never picked one; see `useActiveScene`. */
  untouchedScene?: ScenePreferences;
}) {
  // The canvas comes from the pool (`backdropCanvasPool.ts`) and is placed in
  // this host, so a remount reuses the last backdrop's WebGL context.
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<BackdropRenderer | null>(null);
  // The two stylesheet themes keep their hand-tuned ramps; every other theme
  // paints the mesh from its own accent, so the header and the start screen
  // change with the theme instead of staying violet.
  const themeId = useAppearanceStore(selectEffectiveThemeId);
  const customThemes = useAppearanceStore((s) => s.customThemes);
  // The app's own Reduce-motion preference, so it stops this mesh too and not
  // only the CSS the `data-motion` attribute covers.
  const reduceMotion = useAppearanceStore((s) => s.interfacePreferences.reduceMotion);
  const palette = useMemo(() => {
    const resolved = resolveThemeById(themeId, customThemes);
    if (resolved.source === "builtin" && STYLESHEET_THEME_IDS.includes(resolved.id)) return undefined;
    return resolveTheme(resolved).palette;
  }, [themeId, customThemes]);
  // A scene picture either fills the window field itself or, everywhere else
  // (and when the user asked for colours only), lends the mesh its colours.
  const scene = useActiveScene({ untouched: untouchedScene });
  const showPicture = !colors && field === "window" && scene.kind === "image" && scene.showImage;
  // The `plain` scene: the flat CSS background below, with no mesh and no loop.
  const still = !colors && scene.kind === "plain";
  // Shuffle has not drawn its picture yet: a mesh built now would be thrown
  // away when the picture arrives (the top bar did that on every launch), so
  // the static gradient holds until the scene settles.
  const settling = !colors && scene.kind === "gradient" && scene.pending === true;
  const scenePalette = colors ?? (scene.kind === "image" ? scene.palette : null);
  const override = useMemo(
    () => (scenePalette ? backdropThemeFromScene(scenePalette, theme) : undefined),
    [scenePalette, theme],
  );
  const playingRef = useRef(playing);
  playingRef.current = playing;
  // Optimistic: the canvas mounts, and only a refused context downgrades the
  // page to the static gradient. Probing first would mean creating and throwing
  // away a context on every mount just to learn what the renderer finds out.
  const [webglRefused, setWebglRefused] = useState(false);
  // Bumped when the reduced-motion preference flips, so the effect re-runs and
  // either starts the loop or paints its one frame.
  const [motionEpoch, setMotionEpoch] = useState(0);

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!media?.addEventListener) return;
    const onChange = () => setMotionEpoch((value) => value + 1);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (webglRefused || showPicture || still || settling) return;
    const host = canvasHostRef.current;
    if (!host) return;
    const canvas = acquireBackdropCanvas();
    host.appendChild(canvas);
    const renderer = createBackdropRenderer({
      canvas,
      theme,
      palette,
      override,
      reduceMotion,
      playing: playingRef.current,
      clockOrigin,
      field,
      onRefused: () => setWebglRefused(true),
    });
    if (!renderer) {
      // Refused: the renderer has already released the context. A canvas with
      // no context is a layer the compositor would carry for nothing.
      canvas.remove();
      return;
    }
    rendererRef.current = renderer;
    return () => {
      renderer.dispose({ keepContext: true });
      returnBackdropCanvas(canvas);
      if (rendererRef.current === renderer) rendererRef.current = null;
    };
  }, [theme, palette, override, reduceMotion, clockOrigin, field, webglRefused, motionEpoch, showPicture, still, settling]);

  useEffect(() => {
    rendererRef.current?.setPlaying(playing);
  }, [playing]);

  // CSS is the first paint. A refused GPU drops the canvas so the compositor
  // is not carrying an empty layer; the same gradient stays on this box.
  return (
    <div
      aria-hidden="true"
      data-backdrop={showPicture ? "scene" : settling ? "settling" : webglRefused || still ? "static" : "shader"}
      data-field={field}
      className={className ? `ade-tool-picker-backdrop ${className}` : "ade-tool-picker-backdrop"}
    >
      <div className="ade-tool-picker-static absolute inset-0" />
      {showPicture && scene.kind === "image" ? (
        <SceneImageLayer scene={scene} />
      ) : webglRefused || still || settling ? null : (
        <div ref={canvasHostRef} className="absolute inset-0" />
      )}
    </div>
  );
}
