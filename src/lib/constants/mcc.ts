// Merchant category codes (ISO 18245): the card network's type for a merchant, which banks pass
// through PSD2 (Enable Banking `merchant_category_code`). Not the bank's own app categories — the
// API carries none. Only the common codes are named; anything else shows as its number.

export const MCC_LABELS: Record<string, string> = {
	'4111': 'Public transport',
	'4112': 'Trains',
	'4121': 'Taxis & ride hailing',
	'4131': 'Buses',
	'4511': 'Airlines',
	'4722': 'Travel agencies',
	'4784': 'Tolls',
	'4789': 'Transport',
	'4812': 'Phones & telecom equipment',
	'4814': 'Telecom services',
	'4816': 'Online services',
	'4899': 'Cable & streaming',
	'4900': 'Utilities',
	'5200': 'Home supply',
	'5251': 'Hardware stores',
	'5311': 'Department stores',
	'5331': 'Variety stores',
	'5399': 'General merchandise',
	'5411': 'Supermarkets',
	'5422': 'Butchers',
	'5441': 'Sweets',
	'5451': 'Dairy',
	'5462': 'Bakeries',
	'5499': 'Food stores',
	'5541': 'Fuel',
	'5542': 'Fuel (automated)',
	'5651': 'Clothing',
	'5661': 'Shoes',
	'5691': 'Clothing',
	'5712': 'Furniture',
	'5732': 'Electronics',
	'5734': 'Software',
	'5812': 'Restaurants',
	'5813': 'Bars',
	'5814': 'Fast food',
	'5815': 'Digital media',
	'5816': 'Games',
	'5817': 'Apps & software',
	'5818': 'Digital goods',
	'5912': 'Pharmacies',
	'5942': 'Bookshops',
	'5945': 'Toys & hobbies',
	'5977': 'Cosmetics',
	'5992': 'Florists',
	'5995': 'Pet shops',
	'5999': 'Retail',
	'6011': 'Cash (ATM)',
	'6012': 'Financial services',
	'6300': 'Insurance',
	'7011': 'Hotels',
	'7230': 'Hairdressers & beauty',
	'7298': 'Spas',
	'7311': 'Advertising',
	'7372': 'IT services',
	'7523': 'Parking',
	'7832': 'Cinemas',
	'7922': 'Shows & tickets',
	'7941': 'Sports clubs',
	'7997': 'Gyms & clubs',
	'7999': 'Leisure',
	'8011': 'Doctors',
	'8021': 'Dentists',
	'8062': 'Hospitals',
	'8099': 'Health services',
	'8220': 'Universities',
	'8299': 'Education',
	'8398': 'Charities',
	'9311': 'Taxes',
	'9399': 'Government services'
};

/** Airline-specific codes (3000–3299) and hotel chains (3501–3999) collapse to their family. */
export function mccLabel(code: string | null | undefined): string | null {
	if (!code) return null;
	if (MCC_LABELS[code]) return MCC_LABELS[code];
	const n = Number(code);
	if (n >= 3000 && n <= 3299) return 'Airlines';
	if (n >= 3351 && n <= 3500) return 'Car rental';
	if (n >= 3501 && n <= 3999) return 'Hotels';
	return null;
}
