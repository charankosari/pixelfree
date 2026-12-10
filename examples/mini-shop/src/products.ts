export interface Product {
  id: string;
  name: string;
  category: 'Audio' | 'Home' | 'Wear' | 'Bags';
  price: number;
  emoji: string;
  tint: string;
  blurb: string;
}

export const PRODUCTS: Product[] = [
  { id: 'p1', name: 'Wireless Headphones', category: 'Audio', price: 4999, emoji: '🎧', tint: '#E4EAFB', blurb: 'Over-ear, 40-hour battery and soft memory-foam cushions.' },
  { id: 'p2', name: 'Pocket Speaker', category: 'Audio', price: 2499, emoji: '🔊', tint: '#FBE9E1', blurb: 'Small enough for a pocket, loud enough for a picnic.' },
  { id: 'p3', name: 'Ceramic Mug', category: 'Home', price: 599, emoji: '☕', tint: '#F3EBDD', blurb: 'Hand-glazed, 350 ml, safe in the dishwasher.' },
  { id: 'p4', name: 'Desk Lamp', category: 'Home', price: 1899, emoji: '💡', tint: '#FBF4D3', blurb: 'Warm to cool light with a touch dimmer.' },
  { id: 'p5', name: 'Running Shoes', category: 'Wear', price: 3799, emoji: '👟', tint: '#E0F2EA', blurb: 'Light, breathable and cushioned for daily runs.' },
  { id: 'p6', name: 'Cotton Tee', category: 'Wear', price: 799, emoji: '👕', tint: '#E3F0F7', blurb: 'Heavyweight organic cotton with a relaxed fit.' },
  { id: 'p7', name: 'Everyday Backpack', category: 'Bags', price: 2999, emoji: '🎒', tint: '#F6E3E6', blurb: '20 litres, padded laptop sleeve, water-resistant.' },
  { id: 'p8', name: 'Weekend Duffel', category: 'Bags', price: 3499, emoji: '🧳', tint: '#E9E4F5', blurb: 'Fits a long weekend and an overhead locker.' },
];

export const CATEGORIES = ['All', 'Audio', 'Home', 'Wear', 'Bags'] as const;
export const byId = (id: string) => PRODUCTS.find((p) => p.id === id);
export const money = (n: number) => `₹${n.toLocaleString('en-IN')}`;
