import type { ImageSourcePropType } from 'react-native';
import list from './products.json';

export interface Product {
  id: string;
  name: string;
  category: string;
  price: number;
  tint: string;
  blurb: string;
}

export const PRODUCTS: Product[] = list;

export const PHOTOS: Record<string, ImageSourcePropType> = {
  p1: require('../assets/products/p1.jpg'),
  p2: require('../assets/products/p2.jpg'),
  p3: require('../assets/products/p3.jpg'),
  p4: require('../assets/products/p4.jpg'),
  p5: require('../assets/products/p5.jpg'),
  p6: require('../assets/products/p6.jpg'),
  p7: require('../assets/products/p7.jpg'),
  p8: require('../assets/products/p8.jpg'),
  p9: require('../assets/products/p9.jpg'),
  p10: require('../assets/products/p10.jpg'),
  p11: require('../assets/products/p11.jpg'),
  p12: require('../assets/products/p12.jpg'),
  p13: require('../assets/products/p13.jpg'),
  p14: require('../assets/products/p14.jpg'),
  p15: require('../assets/products/p15.jpg'),
  p16: require('../assets/products/p16.jpg'),
  p17: require('../assets/products/p17.jpg'),
  p18: require('../assets/products/p18.jpg'),
  p19: require('../assets/products/p19.jpg'),
  p20: require('../assets/products/p20.jpg'),
  p21: require('../assets/products/p21.jpg'),
  p22: require('../assets/products/p22.jpg'),
  p23: require('../assets/products/p23.jpg'),
  p24: require('../assets/products/p24.jpg'),
  p25: require('../assets/products/p25.jpg'),
  p26: require('../assets/products/p26.jpg'),
  p27: require('../assets/products/p27.jpg'),
  p28: require('../assets/products/p28.jpg'),
};

export const CATEGORIES = ['All', 'Tech', 'Home', 'Wear', 'Outdoor'] as const;
export const PER_PAGE = 4;
export const inCategory = (c: string) => PRODUCTS.filter((p) => c === 'All' || p.category === c);
export const byId = (id: string | undefined) => PRODUCTS.find((p) => p.id === id);
export const money = (n: number) => `₹${n.toLocaleString('en-IN')}`;
