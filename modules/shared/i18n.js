const dictionaries = {
  en: {
    store_management: 'Store Management',
    dashboard: 'Dashboard', pos: 'POS Sales', products: 'Products', suppliers: 'Suppliers', customers: 'Customers', repairs: 'Repair Service',
    warranty: 'Warranty / After-Sales', stock_control: 'Inventory & Stock', purchases: 'Purchases', reports: 'Reports', settings: 'Settings',
    main: 'Main', management: 'Management', analytics: 'Analytics', system: 'System', home: 'Home', sign_out: 'Sign out', logout: 'Sign out',
    confirm: 'Confirm', change_password: 'Change Password', access_denied: 'Access Denied', open_my_home: 'Open My Home',
    today_sales: 'Today Sales', month_sales: 'Month Sales', total_products: 'Total Products', low_stock: 'Low Stock',
    add: 'Add', save: 'Save', edit: 'Edit', delete: 'Delete', cancel: 'Cancel', actions: 'Actions', status: 'Status', search: 'Search', print: 'Print', finish: 'Finish', clear: 'Clear',
    language: 'Language', english: 'English', khmer: 'Khmer', store_information: 'Store Information', users: 'Users', backup: 'Database Backup', system_activity: 'System Activity',
    pos_hint: 'Choose an item, quantity and customer. Stock source is handled automatically by the system.', all_categories: 'All Categories',
    search_product_placeholder: 'Search Product Code / Serial / Unit Code / name / model...', cart: 'Cart', total: 'Total', checkout: 'Checkout', customer: 'Customer', walk_in: 'Walk-in',
    payment_method: 'Payment Method', exchange_rate: 'Exchange rate', total_usd: 'Total USD', total_riel: 'Total Riel', complete_sale: 'Complete Sale',
    payment_confirmation: 'Payment Confirmation', total_amount: 'Total Amount', optional: 'optional', print_pdf_hint: 'Print opens a normal receipt. For testing, choose Save as PDF in the print dialog.',
    complete_print: 'Complete & Print', no_products: 'No products found.', stock: 'Stock', out_stock: 'Out of stock', not_enough_stock: 'Not enough stock.',
    cart_empty: 'Cart is empty', add_items_first: 'Add items first.', select_credit_customer: 'Select a customer for Credit sale.',
    product_master_hint: 'One product/model is stored once. Product Code identifies the model; Serial Number identifies each physical unit.',
    one_model_many_serials: 'One model can have many physical units with different Serial Numbers.', serial_rows_hint: 'Add a row for each unit that has a Serial Number. Serial must be unique.',
    serial_optional_hint: 'Serial is optional. Units without serial can still be added using Opening Stock quantity.',
    warranty_search_hint: 'Search sold or stocked units and check sale date, source, dealer and remaining warranty.', stock_report: 'Stock Report',
    find_sold_item: 'Find Item / Warranty', search_by_serial_model_date: 'Search by Serial, Unit Code, Product Code, Model, Sale Code, customer/dealer, or sale date/month/year.',
    sale_date: 'Sale Date', sale_month: 'Sale Month', year: 'Year', received_date: 'Received Date', item_warranty_results: 'Item / Warranty Results', sold: 'Sold', no_matching_item: 'No matching item found.',
    stock_report_hint: 'Stock counting list with search, print and selectable CSV/Excel columns.', reports_hint: 'Sales, Repair and physical Stock reconciliation reports.',
    product_models: 'Product Models', system_stock: 'System Stock', physical_stock_reconciliation: 'Physical Stock Reconciliation',
    physical_stock_hint: 'Use this list to count real items and compare Actual Qty with System Qty.', print_count_sheet: 'Print Count Sheet', choose_columns: 'Choose export/print columns',
    count_sheet_footer: 'Print the count sheet for physical counting, save as a Draft Stock Count, or export selected columns to CSV/Excel.'
  },
  km: {
    store_management: 'ប្រព័ន្ធគ្រប់គ្រងហាង',
    dashboard: 'ផ្ទាំងសង្ខេប', pos: 'លក់ទំនិញ (POS)', products: 'ផលិតផល', suppliers: 'អ្នកផ្គត់ផ្គង់', customers: 'អតិថិជន', repairs: 'សេវាជួសជុល',
    warranty: 'ការធានា / ក្រោយលក់', stock_control: 'គ្រប់គ្រងស្តុក', purchases: 'ការបញ្ជាទិញចូល', reports: 'របាយការណ៍', settings: 'ការកំណត់',
    main: 'មុខងារមេ', management: 'ការគ្រប់គ្រង', analytics: 'វិភាគទិន្នន័យ', system: 'ប្រព័ន្ធ', home: 'ទំព័រដើម', sign_out: 'ចាកចេញ', logout: 'ចាកចេញ',
    confirm: 'បញ្ជាក់', change_password: 'ប្ដូរលេខសម្ងាត់', access_denied: 'គ្មានសិទ្ធិចូលប្រើ', open_my_home: 'ទៅកាន់ទំព័រដើម',
    today_sales: 'លក់ថ្ងៃនេះ', month_sales: 'លក់ខែនេះ', total_products: 'ផលិតផលសរុប', low_stock: 'ស្តុកជិតអស់',
    add: 'បន្ថែម', save: 'រក្សាទុក', edit: 'កែប្រែ', delete: 'លុប', cancel: 'បោះបង់', actions: 'សកម្មភាព', status: 'ស្ថានភាព', search: 'ស្វែងរក', print: 'បោះពុម្ព', finish: 'បញ្ចប់', clear: 'សម្អាត',
    language: 'ភាសា', english: 'English', khmer: 'ខ្មែរ', store_information: 'ព័ត៌មានហាង', users: 'អ្នកប្រើប្រាស់', backup: 'បម្រុងទុកទិន្នន័យ', system_activity: 'ប្រវត្តិសកម្មភាពប្រព័ន្ធ',
    pos_hint: 'ជ្រើសរើសទំនិញ ចំនួន និងអតិថិជន។ ប្រភពស្តុកត្រូវបានប្រព័ន្ធជ្រើសរើសដោយស្វ័យប្រវត្តិ។', all_categories: 'ប្រភេទទាំងអស់',
    search_product_placeholder: 'ស្វែងរកកូដផលិតផល / Serial / Unit Code / ឈ្មោះ / Model...', cart: 'កន្ត្រកទំនិញ', total: 'សរុប', checkout: 'គិតប្រាក់', customer: 'អតិថិជន', walk_in: 'ភ្ញៀវទូទៅ',
    payment_method: 'វិធីបង់ប្រាក់', exchange_rate: 'អត្រាប្តូរប្រាក់', total_usd: 'សរុបជាដុល្លារ', total_riel: 'សរុបជារៀល', complete_sale: 'បញ្ចប់ការលក់',
    payment_confirmation: 'បញ្ជាក់ការបង់ប្រាក់', total_amount: 'ទឹកប្រាក់សរុប', optional: 'មិនចាំបាច់', print_pdf_hint: 'ពេល Print នឹងចេញវិក្កយបត្រធម្មតា។ សម្រាប់សាកល្បង អាចជ្រើស Save as PDF។',
    complete_print: 'បញ្ចប់ និងបោះពុម្ព', no_products: 'រកមិនឃើញផលិតផល។', stock: 'ស្តុក', out_stock: 'អស់ស្តុក', not_enough_stock: 'ស្តុកមិនគ្រប់គ្រាន់។',
    cart_empty: 'មិនទាន់មានទំនិញក្នុងកន្ត្រក', add_items_first: 'សូមបន្ថែមទំនិញជាមុន។', select_credit_customer: 'សូមជ្រើសរើសអតិថិជនសម្រាប់ការលក់ជំពាក់ (Credit)។',
    product_master_hint: 'Model ផលិតផលមួយរក្សាទុកតែម្ដង។ Product Code សម្គាល់ Model រីឯ Serial Number សម្គាល់គ្រឿងពិតនីមួយៗ។',
    one_model_many_serials: 'Model មួយអាចមានទំនិញច្រើនគ្រឿងដែលមាន Serial Number ខុសៗគ្នា។', serial_rows_hint: 'បន្ថែមមួយជួរសម្រាប់គ្រឿងនីមួយៗដែលមាន Serial Number។ Serial មិនអាចជាន់គ្នាទេ។',
    serial_optional_hint: 'Serial មិនចាំបាច់មានគ្រប់គ្រឿងទេ។ គ្រឿងគ្មាន Serial អាចបញ្ចូលតាមចំនួន Opening Stock។',
    warranty_search_hint: 'ស្វែងរកទំនិញដែលបានលក់ ឬនៅក្នុងស្តុក ដើម្បីពិនិត្យថ្ងៃលក់ ប្រភព Dealer និងរយៈពេលធានានៅសល់។', stock_report: 'របាយការណ៍ស្តុក',
    find_sold_item: 'ស្វែងរកទំនិញ / ការធានា', search_by_serial_model_date: 'ស្វែងរកតាម Serial, Unit Code, Product Code, Model, លេខវិក្កយបត្រ, អតិថិជន/Dealer ឬថ្ងៃ-ខែ-ឆ្នាំលក់។',
    sale_date: 'ថ្ងៃលក់', sale_month: 'ខែលក់', year: 'ឆ្នាំ', received_date: 'ថ្ងៃទទួលចូល', item_warranty_results: 'លទ្ធផលទំនិញ / ការធានា', sold: 'បានលក់', no_matching_item: 'រកមិនឃើញទំនិញដែលត្រូវគ្នា។',
    stock_report_hint: 'បញ្ជីរាប់ស្តុកដែលអាចស្វែងរក បោះពុម្ព រក្សាទុក និងជ្រើសជួរឈរសម្រាប់ CSV/Excel។', reports_hint: 'របាយការណ៍លក់ ជួសជុល និងការផ្ទៀងផ្ទាត់ស្តុកជាក់ស្ដែង។',
    product_models: 'ចំនួន Model', system_stock: 'ស្តុកក្នុងប្រព័ន្ធ', physical_stock_reconciliation: 'ផ្ទៀងផ្ទាត់ស្តុកជាក់ស្ដែង',
    physical_stock_hint: 'ប្រើបញ្ជីនេះរាប់ទំនិញពិត រួចប្រៀបធៀប Actual Qty ជាមួយ System Qty។', print_count_sheet: 'បោះពុម្ពបញ្ជីរាប់', choose_columns: 'ជ្រើសជួរឈរសម្រាប់ Export/Print',
    count_sheet_footer: 'អាចបោះពុម្ពបញ្ជីសម្រាប់រាប់ទំនិញ រក្សាទុកជា Draft Stock Count ឬ Export ទៅ CSV/Excel។'
  }
};

function translator(lang) {
  const code = lang === 'km' ? 'km' : 'en';
  return key => dictionaries[code][key] || dictionaries.en[key] || key;
}

module.exports = { translator, dictionaries };
