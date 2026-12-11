import type { ImageSourcePropType } from 'react-native';
import list from './products.json';

export interface Product {
  id: string;
  name: string;
  category: 'Audio' | 'Home' | 'Wear' | 'Bags';
  price: number;
  tint: string;
  blurb: string;
}

export const PRODUCTS = list as Product[];

export const PHOTOS: Record<string, ImageSourcePropType> = {
  p1: require('../assets/products/p1.jpg'),
  p2: require('../assets/products/p2.jpg'),
  p3: require('../assets/products/p3.jpg'),
  p4: require('../assets/products/p4.jpg'),
  p5: require('../assets/products/p5.jpg'),
  p6: require('../assets/products/p6.jpg'),
  p7: require('../assets/products/p7.jpg'),
  p8: require('../assets/products/p8.jpg'),
};

export const CATEGORIES = ['All', 'Audio', 'Home', 'Wear', 'Bags'] as const;
export const byId = (id: string) => PRODUCTS.find((p) => p.id === id);
export const money = (n: number) => `₹${n.toLocaleString('en-IN')}`;
