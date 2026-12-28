export interface Skin {
  id: string;
  name: string;
  price: number;
  hoodie: string;
  dark: string;
  pants: string;
  shoe: string;
  cap: string;
  pack: string;
  accent: string;
}

export const SKINS: Skin[] = [
  { id: "teal", name: "Track Teal", price: 0, hoodie: "#0fb5ba", dark: "#0a8a90", pants: "#2b3a67", shoe: "#ff5a3c", cap: "#ff5a3c", pack: "#ffc531", accent: "#ff5a3c" },
  { id: "sunset", name: "Sunset Sprinter", price: 60, hoodie: "#ff7a3c", dark: "#d94f26", pants: "#3a2b5c", shoe: "#ffd34d", cap: "#7b2ff7", pack: "#ffe08a", accent: "#ff5a3c" },
  { id: "neon", name: "Neon Night", price: 150, hoodie: "#23265e", dark: "#14163c", pants: "#101018", shoe: "#3fe0d4", cap: "#ff4fa3", pack: "#3fe0d4", accent: "#ff4fa3" },
  { id: "mint", name: "Mint Fresh", price: 250, hoodie: "#3ddc97", dark: "#1fae72", pants: "#14532d", shoe: "#ffffff", cap: "#0a8a90", pack: "#fff3b0", accent: "#1fae72" },
  { id: "royal", name: "Royal Violet", price: 400, hoodie: "#7b5cff", dark: "#5a3fd6", pants: "#241b4d", shoe: "#ffc531", cap: "#ffc531", pack: "#ff4fa3", accent: "#7b5cff" },
  { id: "gold", name: "Golden Dash", price: 700, hoodie: "#ffc531", dark: "#e08a00", pants: "#5c3a00", shoe: "#fff3b0", cap: "#14213d", pack: "#ff5a3c", accent: "#e08a00" },
];

export function skinById(id: string): Skin {
  return SKINS.find((s) => s.id === id) ?? SKINS[0]!;
}
