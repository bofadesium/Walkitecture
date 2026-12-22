import { type Scene, ShaderMaterial, Texture, Vector3 } from "@babylonjs/core";
import type { Finish, Point, Tint } from "./geometry";
import { type GroundMap, MAX_GRASS } from "./groundMap";

/** What the ground around the house is covered with. */
export type Surface = "turf" | "asphalt" | "concrete" | "gravel";

/** The colors of a landscape, matched to its photo. */
export interface Palette {
  /** Healthy and dried-out grass. */
  lush: Tint;
  dry: Tint;
  /** What the ground turns into near the horizon (the photo's own ground there), and the air's tint in between. */
  far: Tint;
  haze: Tint;
}

/*
 * Everything outdoors is drawn by the small shaders below instead of the scene's own lights: they share one sun (the
 * one in the sky photo), read the shadows painted into the ground map, and fade into the photo at the horizon. Colors
 * are squared on the way in and square-rooted on the way out (close to sRGB, and cheap on a headset). The pictures
 * in public/outdoors are neutral with an average of 0.5, so "picture * 2 * tint" has the tint as its average color.
 */

const LIGHT = `
uniform vec3 sunDir;
uniform vec3 haze;
const vec3 SUN = vec3(0.98, 0.89, 0.74);
const vec3 SKY = vec3(0.36, 0.42, 0.52);
const vec3 BOUNCE = vec3(0.32, 0.32, 0.26);
vec3 skylight(vec3 n) { return mix(BOUNCE, SKY, n.y * 0.5 + 0.5); }
vec3 inAir(vec3 c, float away) { return mix(c, haze, 1.0 - exp(-away / 900.0)); }
`;

const GRASS_COLOR = `
uniform vec3 lush;
uniform vec3 dry;
float hash(vec2 p) {
  p = fract(p * vec2(0.1031, 0.1130));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x * 17.0);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
vec3 grassColor(vec2 p, float dryness) {
  float patches = noise(p * 0.13) * 0.6 + noise(p * 0.53) * 0.4;
  float d = clamp(dryness + (patches - 0.5) * 0.45, 0.0, 1.0);
  return mix(lush, dry, d) * (0.84 + 0.32 * noise(p * 1.4 + 7.0));
}
`;

const GROUND_VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
attribute vec4 color;
uniform mat4 world;
uniform mat4 viewProjection;
varying vec3 vAt;
varying vec2 vOnLot;
varying vec2 vUV;
varying vec3 vTint;
void main() {
  vec4 at = world * vec4(position, 1.0);
  vAt = at.xyz;
  vOnLot = position.xz;
  vUV = uv;
  vTint = color.rgb;
  gl_Position = viewProjection * at;
}`;

const GROUND_FRAGMENT = `
precision highp float;
varying vec3 vAt;
varying vec2 vOnLot;
varying vec2 vUV;
varying vec3 vTint;
uniform vec3 cameraPosition;
uniform sampler2D detail;
uniform sampler2D groundMap;
uniform float mapSize;
uniform vec3 far;
uniform float thatch;
${LIGHT}
${GRASS_COLOR}
void main() {
  float away = length(vAt - cameraPosition);
  vec2 onMap = vOnLot / mapSize;
  vec4 map = texture2D(groundMap, onMap + 0.5);
  // Fields go on past the map's edge the way they reach it, shadows don't.
  map.r *= 1.0 - smoothstep(0.46, 0.49, max(abs(onMap.x), abs(onMap.y)));
  vec3 fine = texture2D(detail, vUV).rgb;
  vec3 c = fine * fine * 2.0;
#ifdef TURF
  // A second, larger and turned copy hides the picture's repeat.
  vec3 coarse = texture2D(detail, vec2(vUV.y, -vUV.x) * 0.27 + 0.31).rgb;
  c *= mix(vec3(1.0), coarse * coarse * 2.0, 0.55) * grassColor(vOnLot, map.b) * vTint;
  // Between the blades you look down into their own shade.
  c *= mix(1.0, mix(thatch, 1.0, smoothstep(2.0, 11.0, away)), step(0.004, map.g));
#else
  c *= vTint * (0.9 + 0.2 * noise(vOnLot * 0.37));
#endif
#ifdef CONCRETE
  // Slabs of 1.5 m, each a slightly different gray, with a joint between them.
  vec2 slab = vUV * ${(2.5 / 1.5).toFixed(4)};
  vec2 joint = abs(fract(slab + 0.5) - 0.5) * 1.5;
  float open = smoothstep(0.003, 0.012 + away * 0.0012, min(joint.x, joint.y));
  c *= (0.94 + 0.12 * hash(floor(slab) + 0.5)) * mix(1.0, mix(0.45, 1.0, open), exp(-away / 18.0));
#endif
  c *= SKY + SUN * sunDir.y * (1.0 - map.r);
  c = mix(c, far, smoothstep(70.0, 420.0, away));
  gl_FragColor = vec4(sqrt(inAir(c, away)), 1.0);
}`;

const SOLID_VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec3 normal;
attribute vec2 uv;
attribute vec4 color;
uniform mat4 world;
uniform mat4 viewProjection;
uniform vec3 cameraPosition;
uniform float time;
varying vec2 vUV;
varying vec3 vLit;
varying vec3 vAt;
varying vec3 vNormal;
${LIGHT}
void main() {
  vec4 at = world * vec4(position, 1.0);
  vec3 n = normalize(mat3(world) * normal);
  float open = color.a;
#ifdef LEAVES
  // A light breeze: whole branches sway slowly, twigs flutter.
  float sway = sin(time * 0.9 + at.x * 0.31 + at.z * 0.23) + 0.35 * sin(time * 3.1 + at.x * 2.3 + at.y * 1.7);
  at.xz += vec2(0.8, 0.6) * sway * 0.012 * min(at.y, 6.0) * open;
  // Leaves let light through: soft on the shaded side, glowing when you look toward the sun.
  float facing = max((dot(n, sunDir) + 0.3) / 1.3, 0.0);
  float glow = pow(max(dot(normalize(at.xyz - cameraPosition), sunDir), 0.0), 3.0) * 0.5;
  vec3 light = skylight(n) * open + SUN * (facing + glow) * open * open * 1.1;
#else
  vec3 light = skylight(n) * open + SUN * max(dot(n, sunDir), 0.0);
#endif
  vUV = uv;
  vAt = at.xyz;
  vNormal = n;
  vLit = color.rgb * light;
  gl_Position = viewProjection * at;
}`;

const SOLID_FRAGMENT = `
precision highp float;
varying vec2 vUV;
varying vec3 vLit;
varying vec3 vAt;
varying vec3 vNormal;
uniform vec3 cameraPosition;
#ifndef PLAIN
uniform sampler2D detail;
#endif
#ifdef GLASS
uniform float skyYaw;
#endif
${LIGHT}
void main() {
  float away = length(vAt - cameraPosition);
#if defined(LEAVES)
  // The picture's lower half is the mask. Small in the distance it blurs and would thin the trees out: make up for it.
  vec2 texel = vUV * 1024.0;
  float blur = max(0.5 * log2(max(dot(dFdx(texel), dFdx(texel)), dot(dFdy(texel), dFdy(texel)))), 0.0);
  if (texture2D(detail, vec2(vUV.x, vUV.y * 0.5)).g * (1.0 + 0.3 * blur) < 0.5) discard;
  vec3 c = texture2D(detail, vec2(vUV.x, vUV.y * 0.5 + 0.5)).rgb;
  c = c * c * 2.0 * vLit;
#elif defined(GLASS)
  // Windows show a dark room and, more at a glancing angle, the sky.
  vec3 view = normalize(vAt - cameraPosition);
  vec3 mirrored = reflect(view, vNormal);
  float up = max(asin(clamp(mirrored.y, -1.0, 1.0)), 0.26);
  vec2 onSky = vec2((atan(mirrored.x, mirrored.z) - skyYaw) / 6.2831853 + 0.5, (up - 0.2443) / 1.3265);
  vec3 sky = texture2D(detail, onSky).rgb;
  float glancing = pow(1.0 - abs(dot(view, vNormal)), 4.0);
  vec3 c = vLit * 0.3 + sky * sky * (0.22 + 0.6 * glancing);
#elif defined(PLAIN)
  vec3 c = vLit;
#else
  vec3 c = texture2D(detail, vUV).rgb;
  c = c * c * 2.0 * vLit;
#endif
  gl_FragColor = vec4(sqrt(inAir(c, away)), 1.0);
}`;

const BLADE_VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec4 blade;
#ifdef INSTANCES
attribute vec4 world0;
attribute vec4 world1;
attribute vec4 world2;
attribute vec4 world3;
#endif
uniform mat4 world;
uniform mat4 viewProjection;
uniform vec3 cameraPosition;
uniform vec3 walker;
uniform float time;
uniform sampler2D detail;
uniform sampler2D groundMap;
uniform float mapSize;
uniform vec3 reach;
uniform float thickness;
varying vec3 vColor;
${LIGHT}
${GRASS_COLOR}
void main() {
#ifdef INSTANCES
  vec2 root = (mat4(world0, world1, world2, world3) * vec4(position.x, 0.0, position.z, 1.0)).xz;
#else
  vec2 root = position.xz;
#endif
  float t = position.y;
  vec4 map = texture2D(groundMap, root / mapSize + 0.5);
  vec3 at = (world * vec4(root.x, 0.0, root.y, 1.0)).xyz;
  at.y = 0.0;
  float away = distance(at.xz, walker.xz);
  // Fewer and fewer blades toward the edge of the reach, so the grass never ends in a line.
  float here = step(blade.z, reach.z * (1.0 - smoothstep(reach.x, reach.y, away)));
  float clumps = 0.6 + 0.8 * noise(root * 2.3 + 3.0);
  float height = map.g * ${MAX_GRASS.toFixed(2)} * (0.55 + 0.6 * blade.w) * mix(1.0, clumps, 0.7) * here;
  height *= step(0.01, map.g);
  float lean = 0.25 + 0.75 * fract(blade.w * 7.31);
  vec2 toward = vec2(cos(blade.y), sin(blade.y));
  // The breeze runs over the grass in slow waves.
  float gust = sin(time * 1.4 + root.x * 0.5 + root.y * 0.35) * 0.5 + sin(time * 3.7 + root.x * 2.1 - root.y * 1.3 + blade.w * 6.0) * 0.2;
  vec2 bend = toward * lean * 0.75 + vec2(0.8, 0.6) * gust * 0.35;
  at.xz += bend * height * t * t;
  at.y += height * t * (1.0 - 0.28 * lean * t) - 0.02;
  // Never thinner than about a pixel, or the grass would glitter.
  float seen = distance(at, cameraPosition);
  float width = max(thickness * (0.7 + 0.6 * fract(blade.w * 3.7)), seen * 0.0011) * (1.0 - t * t * 0.85);
  vec2 sideways = normalize(vec2(-toward.y, toward.x) + 0.6 * normalize(vec2(cameraPosition.z - at.z, at.x - cameraPosition.x) + 0.0001));
  at.xz += sideways * blade.x * width * 0.5 * step(0.001, height);

  vec3 speck = texture2D(detail, root * 0.476).rgb;
  float straw = step(0.93, fract(blade.w * 23.7)) * 0.6;
  vec3 c = grassColor(root, clamp(map.b + straw, 0.0, 1.0)) * mix(vec3(1.0), speck * speck * 2.0, 0.6);
  c *= mix(0.42, 1.28, pow(t, 0.8)) * (0.8 + 0.4 * fract(blade.w * 11.3));
  float glow = pow(max(dot(normalize(at - cameraPosition), sunDir), 0.0), 3.0) * t;
  float sunlit = 1.0 - map.r;
  // Thin blades catch the light at every angle: lit mostly like the lawn as a whole.
  c *= SKY * mix(0.7, 1.05, t) + SUN * sunlit * (sunDir.y * (0.86 + 0.24 * dot(toward, sunDir.xz)) + 0.45 * glow);
  vColor = sqrt(inAir(c, seen));
  gl_Position = viewProjection * vec4(at, 1.0);
}`;

const BLADE_FRAGMENT = `
precision mediump float;
varying vec3 vColor;
void main() { gl_FragColor = vec4(vColor, 1.0); }`;

const COMMON_UNIFORMS = ["world", "viewProjection", "cameraPosition", "sunDir", "haze"];

/** The outdoors' materials; pictures load once and are shared. */
export class OutdoorMaterials {
  private readonly pictures = new Map<string, Texture>();
  private readonly materials = new Map<string, ShaderMaterial>();

  /** `sun`: direction toward the sun in the scene; `sky`: the sky photo and its turn, for reflections in windows. */
  constructor(
    private readonly scene: Scene,
    private readonly palette: Palette,
    private readonly sun: Point,
    private readonly map: GroundMap,
    private readonly sky: { picture: Texture; yaw: number },
  ) {}

  private picture(name: string): Texture {
    let picture = this.pictures.get(name);
    if (!picture) {
      picture = new Texture(`/outdoors/${name}.jpg`, this.scene, false, true, Texture.TRILINEAR_SAMPLINGMODE);
      picture.anisotropicFilteringLevel = 8;
      this.pictures.set(name, picture);
    }
    return picture;
  }

  private make(name: string, build: () => ShaderMaterial): ShaderMaterial {
    let material = this.materials.get(name);
    if (!material) {
      material = build();
      material.setVector3("sunDir", new Vector3(...this.sun));
      material.setVector3("haze", new Vector3(...this.palette.haze));
      this.materials.set(name, material);
    }
    return material;
  }

  private withGrass(material: ShaderMaterial): ShaderMaterial {
    material.setVector3("lush", new Vector3(...this.palette.lush));
    material.setVector3("dry", new Vector3(...this.palette.dry));
    material.setTexture("groundMap", this.map.texture);
    material.setFloat("mapSize", this.map.size);
    return material;
  }

  /** The ground's own material for one kind of surface. */
  ground(surface: Surface): ShaderMaterial {
    return this.make(`ground:${surface}`, () => {
      const material = new ShaderMaterial(
        `outdoors:${surface}`,
        this.scene,
        { vertexSource: GROUND_VERTEX, fragmentSource: GROUND_FRAGMENT },
        {
          attributes: ["position", "uv", "color"],
          uniforms: [...COMMON_UNIFORMS, "mapSize", "far", "thatch", "lush", "dry"],
          samplers: ["detail", "groundMap"],
          defines: [surface.toUpperCase()],
        },
      );
      material.setTexture("detail", this.picture(surface));
      material.setVector3("far", new Vector3(...this.palette.far));
      material.setFloat("thatch", 1);
      return this.withGrass(material);
    });
  }

  /** The material of houses, fences and trees. */
  solid(finish: Finish): ShaderMaterial {
    return this.make(finish, () => {
      const material = new ShaderMaterial(
        `outdoors:${finish}`,
        this.scene,
        { vertexSource: SOLID_VERTEX, fragmentSource: SOLID_FRAGMENT },
        {
          attributes: ["position", "normal", "uv", "color"],
          uniforms: [...COMMON_UNIFORMS, "time", "skyYaw"],
          samplers: finish === "plain" ? [] : ["detail"],
          defines: finish === "plain" || finish === "leaves" || finish === "glass" ? [finish.toUpperCase()] : [],
        },
      );
      if (finish === "glass") material.setTexture("detail", this.sky.picture).setFloat("skyYaw", this.sky.yaw);
      else if (finish !== "plain") material.setTexture("detail", this.picture(finish));
      material.setFloat("time", 0);
      material.backFaceCulling = finish !== "leaves"; // twigs are flat cards, seen from both sides
      return material;
    });
  }

  /** The material of one layer of grass blades (outdoors/grass.ts). */
  blades(layer: string): ShaderMaterial {
    return this.make(`blades:${layer}`, () => {
      const material = new ShaderMaterial(
        `outdoors:blades:${layer}`,
        this.scene,
        { vertexSource: BLADE_VERTEX, fragmentSource: BLADE_FRAGMENT },
        {
          attributes: ["position", "blade"],
          uniforms: [...COMMON_UNIFORMS, "walker", "time", "mapSize", "reach", "thickness", "lush", "dry"],
          samplers: ["detail", "groundMap"],
        },
      );
      material.setTexture("detail", this.picture("turf"));
      material.setFloat("time", 0);
      material.setVector3("walker", Vector3.Zero());
      material.backFaceCulling = false;
      return this.withGrass(material);
    });
  }

  /** Moves the breeze on. */
  setTime(seconds: number): void {
    for (const material of this.materials.values()) {
      if (material.options.uniforms.includes("time")) material.setFloat("time", seconds);
    }
  }

  dispose(): void {
    for (const material of this.materials.values()) material.dispose();
    for (const picture of this.pictures.values()) picture.dispose();
    this.materials.clear();
    this.pictures.clear();
  }
}
