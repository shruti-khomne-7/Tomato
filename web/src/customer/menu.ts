import type { Dish } from '../ui/Drawings.js';

export interface MenuItem {
  dish: Dish;
  name: string;
  about: string;
  price: number;
}

export const MENU: MenuItem[] = [
  { dish: 'dosa', name: 'Masala dosa', about: 'Crisp, with potato, coconut and tomato chutney', price: 120 },
  { dish: 'rice', name: 'Tomato rice', about: 'The house dish. Slow tomatoes, curry leaves', price: 140 },
  { dish: 'idli', name: 'Idli sambar', about: 'Three soft idlis and a bowl of sambar', price: 80 },
  { dish: 'vada', name: 'Medu vada', about: 'Three lentil rings, fried to order', price: 70 },
  { dish: 'coffee', name: 'Filter coffee', about: 'Strong, milky, in a steel tumbler', price: 40 },
  { dish: 'jamun', name: 'Gulab jamun', about: 'Three, warm, in cardamom syrup', price: 60 },
];

/** How many of each dish. */
export type Cart = Partial<Record<Dish, number>>;

export const cartItems = (cart: Cart) =>
  MENU.flatMap(({ dish, name, price }) => {
    const quantity = cart[dish] ?? 0;
    return quantity > 0 ? [{ name, quantity, price }] : [];
  });
