/** The town: one sun with shadows, light from the sky, and mist that turns into the page. */
export const TOWN_VERTEX = `#version 300 es
layout(location = 0) in vec3 place;
layout(location = 1) in vec3 face;
layout(location = 2) in vec4 paint;
uniform mat4 view;
uniform mat4 sunView;
uniform mat4 model;
out vec3 spot;
out vec3 side;
out vec4 colour;
out vec4 inSun;
void main() {
  vec4 world = model * vec4(place, 1.0);
  spot = world.xyz;
  side = mat3(model) * face;
  colour = paint;
  inSun = sunView * world;
  gl_Position = view * world;
}`;

export const TOWN_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2DShadow;
in vec3 spot;
in vec3 side;
in vec4 colour;
in vec4 inSun;
uniform sampler2DShadow shadows;
uniform vec3 sun;
uniform vec3 eye;
uniform vec3 mist;
uniform vec2 mistFrom;
uniform vec2 middle;
uniform float alpha;
uniform float bias;
uniform float edge;
out vec4 picture;

float lit(vec3 normal) {
  vec3 at = inSun.xyz * 0.5 + 0.5;
  if (at.x < 0.0 || at.x > 1.0 || at.y < 0.0 || at.y > 1.0) return 1.0;
  float gap = bias * (1.0 + 2.0 * (1.0 - max(0.0, dot(normal, sun))));
  float sum = 0.0;
  vec2 texel = 1.0 / vec2(textureSize(shadows, 0));
  for (int x = -1; x <= 1; x++) {
    for (int y = -1; y <= 1; y++) {
      sum += texture(shadows, vec3(at.xy + vec2(x, y) * texel, at.z - gap));
    }
  }
  return sum / 9.0;
}

void main() {
  vec3 normal = normalize(side);
  if (dot(normal, eye - spot) < 0.0) normal = -normal;
  vec3 base = colour.rgb;
  if (colour.a > 0.5 && abs(normal.y) < 0.3) {
    // Windows, painted on the walls. They fade where they would be too small to see.
    float along = dot(spot, normalize(vec3(-normal.z, 0.0, normal.x)));
    vec2 grid = vec2(along / 0.036, (spot.y - 0.012) / 0.046);
    vec2 wide = fwidth(grid);
    vec2 cell = fract(grid);
    vec2 inside = smoothstep(vec2(0.28, 0.34) - wide, vec2(0.28, 0.34) + wide, cell)
                - smoothstep(vec2(0.72, 0.78) - wide, vec2(0.72, 0.78) + wide, cell);
    float seen = 1.0 - smoothstep(0.35, 0.8, max(wide.x, wide.y));
    base = mix(base, base * vec3(0.62, 0.6, 0.66), inside.x * inside.y * seen);
  }
  float facing = max(0.0, dot(normal, sun));
  float light = facing * (facing > 0.0 ? lit(normal) : 0.0);
  vec3 sky = mix(vec3(0.66, 0.6, 0.6), vec3(0.76, 0.75, 0.8), normal.y * 0.5 + 0.5);
  vec3 seen = base * (sky + light * vec3(0.42, 0.38, 0.3));
  float far = smoothstep(mistFrom.x, mistFrom.y, distance(spot.xz, middle));
  // Outside the last street there is nothing but mist.
  far = max(far, smoothstep(edge, edge + 1.6, max(abs(spot.x), abs(spot.z))));
  picture = vec4(mix(seen, mist, far), alpha);
}`;

export const SHADOW_VERTEX = `#version 300 es
layout(location = 0) in vec3 place;
uniform mat4 sunView;
void main() { gl_Position = sunView * vec4(place, 1.0); }`;

export const SHADOW_FRAGMENT = `#version 300 es
precision mediump float;
void main() {}`;

/** Routes, circles and the soft shadow under a scooter. */
export const PAINT_VERTEX = `#version 300 es
layout(location = 0) in vec3 place;
uniform mat4 view;
void main() { gl_Position = view * vec4(place, 1.0); }`;

export const PAINT_FRAGMENT = `#version 300 es
precision mediump float;
uniform vec4 colour;
out vec4 picture;
void main() { picture = colour; }`;
