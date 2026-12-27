import type { Dish } from '../ui/Dishes.js';

export interface MenuItem {
  dish: Dish;
  name: string;
  about: string;
  price: number;
  isVeg: boolean;
}
export interface Category {
  name: string;
  items: MenuItem[];
}

/** One menu for each kitchen, in the order of KITCHENS. */
export const MENUS: Category[][] = [
  [
    {
      name: 'Dosa, idli and vada',
      items: [
        { dish: 'dosa', name: 'Masala dosa', about: 'Crisp, with potato, coconut and tomato chutney', price: 120, isVeg: true },
        { dish: 'idli', name: 'Idli sambar', about: 'Three soft idlis and a bowl of sambar', price: 80, isVeg: true },
        { dish: 'vada', name: 'Medu vada', about: 'Three lentil rings, fried to order', price: 70, isVeg: true },
      ],
    },
    {
      name: 'Rice',
      items: [
        { dish: 'rice', name: 'Tomato rice', about: 'The house dish. Slow tomatoes, curry leaves', price: 140, isVeg: true },
      ],
    },
    {
      name: 'Coffee and sweets',
      items: [
        { dish: 'coffee', name: 'Filter coffee', about: 'Strong, milky, in a steel tumbler', price: 40, isVeg: true },
        { dish: 'jamun', name: 'Gulab jamun', about: 'Three, warm, in cardamom syrup', price: 60, isVeg: true },
      ],
    },
  ],
  [
    {
      name: 'From the grill',
      items: [
        { dish: 'paneer', name: 'Paneer tikka', about: 'Charred at the edges, with peppers and mint', price: 190, isVeg: true },
        { dish: 'chicken', name: 'Chicken tikka', about: 'Six pieces off the coals, onions and lime', price: 230, isVeg: false },
      ],
    },
    {
      name: 'Curry, rice and bread',
      items: [
        { dish: 'dal', name: 'Dal makhani', about: 'Black lentils, a night on the coals, butter', price: 170, isVeg: true },
        { dish: 'biryani', name: 'Chicken biryani', about: 'Sealed pot, long rice, fried onions', price: 250, isVeg: false },
        { dish: 'naan', name: 'Butter naan', about: 'Blistered and brushed, one piece', price: 45, isVeg: true },
      ],
    },
    {
      name: 'Drinks',
      items: [
        { dish: 'lassi', name: 'Mango lassi', about: 'Thick curd and ripe mango', price: 90, isVeg: true },
      ],
    },
  ],
  [
    {
      name: 'Fish and eggs',
      items: [
        { dish: 'fish', name: 'Coconut fish curry', about: 'Seer fish, raw mango, green chilli', price: 260, isVeg: false },
        { dish: 'prawns', name: 'Pepper prawns', about: 'Dry fried with curry leaves', price: 290, isVeg: false },
        { dish: 'egg', name: 'Egg roast', about: 'Two eggs in dark onion masala', price: 130, isVeg: false },
      ],
    },
    {
      name: 'Vegetables and appam',
      items: [
        { dish: 'stew', name: 'Vegetable stew', about: 'Carrot, beans and potato in coconut milk', price: 160, isVeg: true },
        { dish: 'appam', name: 'Appam', about: 'Two lace-edged rice pancakes', price: 60, isVeg: true },
      ],
    },
    {
      name: 'Sweets',
      items: [
        { dish: 'payasam', name: 'Payasam', about: 'Warm vermicelli pudding with cashews', price: 80, isVeg: true },
      ],
    },
  ],
];

/** Food from one kitchen, and how many of each dish. */
export interface Cart {
  kitchen: number;
  amounts: Partial<Record<Dish, number>>;
}

export const cartItems = ({ kitchen, amounts }: Cart) =>
  (MENUS[kitchen] ?? []).flatMap(({ items }) =>
    items.flatMap(({ dish, name, price }) => {
      const quantity = amounts[dish] ?? 0;
      return quantity > 0 ? [{ name, quantity, price }] : [];
    }),
  );
