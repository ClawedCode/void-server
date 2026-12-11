export const API_BASE = '/wallet/api/wallet';

// Truncate key helper - shows first N and last M characters
export const truncateKey = (key, first = 4, last = 4) => {
  if (!key || key.length <= first + last + 3) return key;
  return `${key.slice(0, first)}...${key.slice(-last)}`;
};
