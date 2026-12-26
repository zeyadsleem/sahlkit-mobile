/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./app/**/*.{ts,tsx}", "./src/**/*.{ts,tsx}"],
  presets: [require("nativewind/preset")],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: require("./src/lib/identity.json").primary,
          dark: require("./src/lib/identity.json").primaryDark,
        },
      },
    },
  },
  plugins: [],
};
