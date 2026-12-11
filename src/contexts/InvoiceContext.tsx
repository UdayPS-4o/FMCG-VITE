import React, { createContext, useContext } from 'react';

export interface Option {
  value: string;
  label: string;
  stockLimit?: number;
  name?: string;
  balance?: string;
  gst?: string;
}

export interface ItemData {
  item: string;
  godown: string;
  unit: string;
  stock: string;
  pack: string;
  gst: string;
  pcBx: string;
  mrp: string;
  rate: string;
  qty: string;
  cess: string;
  schRs: string;
  sch: string;
  cd: string;
  amount: string;
  netAmount: string;
  selectedItem: any;
  stockLimit: number;
  itemCode?: string;    // BILLDTL.CODE - Item Code from original bill
  itemName?: string;    // BILLDTL.PRODUCT - Item Name from original bill
  billdtlUnit?: string; // Original UNIT from BILLDTL for reference
  schDisabled?: boolean; // Flag to prevent auto-scheme if manually overridden
  capToStock?: boolean;  // App-order line: once stock is known, cut qty down to the godown's stock (one time)
}

export interface InvoiceContextType {
  pmplData: any[];
  stockList: Record<string, any>;
  setStockList?: React.Dispatch<React.SetStateAction<Record<string, any>>>;
  godownOptions: Option[];
  partyOptions: Option[];
  smOptions: Option[];
  items: ItemData[];
  updateItem: (index: number, data: ItemData) => void;
  removeItem: (index: number) => void;
  addItem: () => void;
  calculateTotal: () => string;
  loading: boolean;
  error: string | null;
  expandedIndex?: number;
  setExpandedIndex?: React.Dispatch<React.SetStateAction<number>>;
  invoiceIdInfo: {
    nextInvoiceId: number;
    nextSeries: Record<string, number>;
  };
  invoiceIdError?: string | null;
  focusNewItemIndex?: number | null;
  setFocusNewItemIndex?: React.Dispatch<React.SetStateAction<number | null>>;
  setItems?: React.Dispatch<React.SetStateAction<ItemData[]>>;
}

export const InvoiceContext = createContext<InvoiceContextType>({
  pmplData: [],
  stockList: {},
  setStockList: () => {},
  godownOptions: [],
  partyOptions: [],
  smOptions: [],
  items: [],
  updateItem: () => {},
  removeItem: () => {},
  addItem: () => {},
  calculateTotal: () => '0.00',
  loading: false,
  error: null,
  expandedIndex: 0,
  setExpandedIndex: () => {},
  invoiceIdInfo: {
    nextInvoiceId: 1,
    nextSeries: {},
  },
  focusNewItemIndex: null,
  setFocusNewItemIndex: () => {},
  setItems: () => {},
});

export const useInvoiceContext = () => useContext(InvoiceContext);
