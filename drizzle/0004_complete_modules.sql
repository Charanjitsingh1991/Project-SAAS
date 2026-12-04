CREATE TABLE `attendance_devices` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`name` text NOT NULL,
	`serial_number` text NOT NULL,
	`secret_hash` text NOT NULL,
	`secret_hint` text DEFAULT '' NOT NULL,
	`attlog_stamp` text,
	`last_seen_at` integer,
	`last_ip` text,
	`active` integer DEFAULT true NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `attendance_devices_serial` ON `attendance_devices` (`serial_number`);--> statement-breakpoint
CREATE UNIQUE INDEX `attendance_devices_secret` ON `attendance_devices` (`secret_hash`);--> statement-breakpoint
CREATE INDEX `attendance_devices_org` ON `attendance_devices` (`org_id`);--> statement-breakpoint
CREATE TABLE `attendance_punches` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`device_id` integer NOT NULL,
	`pin` text NOT NULL,
	`employee_id` integer,
	`punch_time` text NOT NULL,
	`state` integer,
	`verify_mode` integer,
	`source` text DEFAULT 'adms' NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`device_id`) REFERENCES `attendance_devices`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `attendance_punch_dedup` ON `attendance_punches` (`device_id`,`pin`,`punch_time`);--> statement-breakpoint
CREATE INDEX `attendance_punch_emp` ON `attendance_punches` (`org_id`,`employee_id`,`punch_time`);--> statement-breakpoint
CREATE INDEX `attendance_punch_device` ON `attendance_punches` (`device_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `batch_stock` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`batch_id` integer NOT NULL,
	`product_id` integer NOT NULL,
	`warehouse_id` integer NOT NULL,
	`quantity` real DEFAULT 0 NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`batch_id`) REFERENCES `stock_batches`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`warehouse_id`) REFERENCES `warehouses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `batch_stock_wh` ON `batch_stock` (`batch_id`,`warehouse_id`);--> statement-breakpoint
CREATE INDEX `batch_stock_product` ON `batch_stock` (`product_id`);--> statement-breakpoint
CREATE TABLE `bom_lines` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`bom_id` integer NOT NULL,
	`component_id` integer NOT NULL,
	`quantity` real NOT NULL,
	`scrap_pct` real DEFAULT 0 NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`bom_id`) REFERENCES `boms`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`component_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `bom_lines_bom` ON `bom_lines` (`bom_id`);--> statement-breakpoint
CREATE TABLE `boms` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`product_id` integer NOT NULL,
	`name` text NOT NULL,
	`output_qty` real DEFAULT 1 NOT NULL,
	`labour_cost_per_unit` integer DEFAULT 0 NOT NULL,
	`overhead_cost_per_unit` integer DEFAULT 0 NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`notes` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `boms_org_product` ON `boms` (`org_id`,`product_id`);--> statement-breakpoint
CREATE TABLE `consolidation_eliminations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`group_id` integer NOT NULL,
	`memo` text NOT NULL,
	`period_from` text NOT NULL,
	`period_to` text NOT NULL,
	`lines` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`group_id`) REFERENCES `consolidation_groups`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `consolidation_elim_group` ON `consolidation_eliminations` (`group_id`);--> statement-breakpoint
CREATE TABLE `consolidation_groups` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`name` text NOT NULL,
	`org_ids` text DEFAULT '[]' NOT NULL,
	`presentation_currency` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `consolidation_groups_user` ON `consolidation_groups` (`user_id`);--> statement-breakpoint
CREATE TABLE `einvoice_settings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`legal_name` text,
	`trade_name` text,
	`address_line1` text,
	`address_line2` text,
	`city` text,
	`pincode` text,
	`phone` text,
	`email` text,
	`legal_id_type` text,
	`legal_id` text,
	`legal_authority` text,
	`iban` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `einvoice_settings_org` ON `einvoice_settings` (`org_id`);--> statement-breakpoint
CREATE TABLE `fx_rates` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`currency` text NOT NULL,
	`rate` real NOT NULL,
	`date` text NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `fx_rates_org_cur` ON `fx_rates` (`org_id`,`currency`,`id`);--> statement-breakpoint
CREATE TABLE `fx_revaluations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`date` text NOT NULL,
	`rates` text DEFAULT '{}' NOT NULL,
	`ar_adjustment` integer DEFAULT 0 NOT NULL,
	`ap_adjustment` integer DEFAULT 0 NOT NULL,
	`net_gain_loss` integer DEFAULT 0 NOT NULL,
	`entry_ids` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'posted' NOT NULL,
	`created_by` integer,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `fx_reval_org_date` ON `fx_revaluations` (`org_id`,`date`);--> statement-breakpoint
CREATE TABLE `helpdesk_channels` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`email_enabled` integer DEFAULT true NOT NULL,
	`chat_enabled` integer DEFAULT false NOT NULL,
	`chat_greeting` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `helpdesk_channels_org` ON `helpdesk_channels` (`org_id`);--> statement-breakpoint
CREATE TABLE `key_result_checkins` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`key_result_id` integer NOT NULL,
	`value` real NOT NULL,
	`status` text DEFAULT 'on_track' NOT NULL,
	`note` text,
	`author_user_id` integer,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`key_result_id`) REFERENCES `key_results`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `kr_checkins_kr` ON `key_result_checkins` (`key_result_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `key_results` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`objective_id` integer NOT NULL,
	`title` text NOT NULL,
	`unit` text DEFAULT '' NOT NULL,
	`start_value` real DEFAULT 0 NOT NULL,
	`target_value` real DEFAULT 100 NOT NULL,
	`current_value` real DEFAULT 0 NOT NULL,
	`owner_employee_id` integer,
	`due_date` text,
	`status` text DEFAULT 'on_track' NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`objective_id`) REFERENCES `objectives`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `key_results_objective` ON `key_results` (`objective_id`);--> statement-breakpoint
CREATE INDEX `key_results_owner` ON `key_results` (`owner_employee_id`);--> statement-breakpoint
CREATE TABLE `objectives` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`level` text DEFAULT 'individual' NOT NULL,
	`department_id` integer,
	`owner_employee_id` integer,
	`parent_id` integer,
	`cycle` text NOT NULL,
	`due_date` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`department_id`) REFERENCES `departments`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`owner_employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `objectives_org_cycle` ON `objectives` (`org_id`,`cycle`);--> statement-breakpoint
CREATE INDEX `objectives_owner` ON `objectives` (`owner_employee_id`);--> statement-breakpoint
CREATE TABLE `po_shipments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`po_id` integer NOT NULL,
	`vendor_id` integer NOT NULL,
	`carrier` text,
	`tracking_no` text,
	`shipped_on` text NOT NULL,
	`items` text DEFAULT '[]' NOT NULL,
	`note` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`po_id`) REFERENCES `purchase_orders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`vendor_id`) REFERENCES `vendors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `po_shipments_po` ON `po_shipments` (`po_id`);--> statement-breakpoint
CREATE TABLE `production_order_lines` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`order_id` integer NOT NULL,
	`component_id` integer NOT NULL,
	`required_qty` real NOT NULL,
	`consumed_qty` real DEFAULT 0 NOT NULL,
	`unit_cost` integer DEFAULT 0 NOT NULL,
	`cost` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `production_orders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`component_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `mo_lines_order` ON `production_order_lines` (`order_id`);--> statement-breakpoint
CREATE TABLE `production_orders` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`number` text NOT NULL,
	`bom_id` integer NOT NULL,
	`product_id` integer NOT NULL,
	`warehouse_id` integer NOT NULL,
	`quantity` real NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`planned_date` text,
	`note` text,
	`material_cost` integer DEFAULT 0 NOT NULL,
	`labour_cost` integer DEFAULT 0 NOT NULL,
	`overhead_cost` integer DEFAULT 0 NOT NULL,
	`total_cost` integer DEFAULT 0 NOT NULL,
	`unit_cost` integer DEFAULT 0 NOT NULL,
	`batch_no` text,
	`released_at` integer,
	`completed_at` integer,
	`created_by` integer,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`bom_id`) REFERENCES `boms`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`warehouse_id`) REFERENCES `warehouses`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mo_org_number` ON `production_orders` (`org_id`,`number`);--> statement-breakpoint
CREATE INDEX `mo_org_status` ON `production_orders` (`org_id`,`status`);--> statement-breakpoint
CREATE TABLE `quote_signature_requests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`quote_id` integer NOT NULL,
	`token` text NOT NULL,
	`signer_email` text NOT NULL,
	`sent_by_id` integer,
	`email_sent` integer DEFAULT false NOT NULL,
	`viewed_at` integer,
	`revoked_at` integer,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`quote_id`) REFERENCES `quotes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `quote_sign_token` ON `quote_signature_requests` (`token`);--> statement-breakpoint
CREATE INDEX `quote_sign_quote` ON `quote_signature_requests` (`quote_id`);--> statement-breakpoint
CREATE TABLE `quote_signatures` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`quote_id` integer NOT NULL,
	`request_id` integer NOT NULL,
	`decision` text NOT NULL,
	`signer_name` text NOT NULL,
	`signer_email` text NOT NULL,
	`signature_path` text,
	`decline_reason` text,
	`consent` integer DEFAULT false NOT NULL,
	`ip` text,
	`user_agent` text,
	`document_hash` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`quote_id`) REFERENCES `quotes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`request_id`) REFERENCES `quote_signature_requests`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `quote_signature_request` ON `quote_signatures` (`request_id`);--> statement-breakpoint
CREATE INDEX `quote_signature_quote` ON `quote_signatures` (`quote_id`);--> statement-breakpoint
CREATE TABLE `report_subscriptions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`frequency` text DEFAULT 'weekly' NOT NULL,
	`weekday` integer DEFAULT 1 NOT NULL,
	`day_of_month` integer DEFAULT 1 NOT NULL,
	`modules` text DEFAULT '[]' NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`last_sent_at` integer,
	`last_error` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `report_subscription_user` ON `report_subscriptions` (`org_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `report_subscription_active` ON `report_subscriptions` (`active`);--> statement-breakpoint
CREATE TABLE `shift_assignments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`employee_id` integer NOT NULL,
	`date` text NOT NULL,
	`shift_id` integer,
	`published` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`shift_id`) REFERENCES `shifts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shift_assign_emp_date` ON `shift_assignments` (`employee_id`,`date`);--> statement-breakpoint
CREATE INDEX `shift_assign_org_date` ON `shift_assignments` (`org_id`,`date`);--> statement-breakpoint
CREATE TABLE `shifts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`name` text NOT NULL,
	`start_time` text NOT NULL,
	`end_time` text NOT NULL,
	`break_minutes` integer DEFAULT 0 NOT NULL,
	`grace_minutes` integer DEFAULT 0 NOT NULL,
	`overnight` integer DEFAULT false NOT NULL,
	`color` text DEFAULT 'sky' NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shifts_org_name` ON `shifts` (`org_id`,`name`);--> statement-breakpoint
CREATE TABLE `stock_allocations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`movement_id` integer NOT NULL,
	`product_id` integer NOT NULL,
	`warehouse_id` integer NOT NULL,
	`batch_id` integer,
	`serial_id` integer,
	`quantity` real NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`movement_id`) REFERENCES `stock_movements`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`warehouse_id`) REFERENCES `warehouses`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`batch_id`) REFERENCES `stock_batches`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`serial_id`) REFERENCES `stock_serials`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `alloc_movement` ON `stock_allocations` (`movement_id`);--> statement-breakpoint
CREATE INDEX `alloc_batch` ON `stock_allocations` (`batch_id`);--> statement-breakpoint
CREATE INDEX `alloc_serial` ON `stock_allocations` (`serial_id`);--> statement-breakpoint
CREATE TABLE `stock_batches` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`product_id` integer NOT NULL,
	`batch_no` text NOT NULL,
	`mfg_date` text,
	`expiry_date` text,
	`unit_cost` integer DEFAULT 0 NOT NULL,
	`source_type` text,
	`source_id` integer,
	`received_at` integer DEFAULT (unixepoch()) NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `batch_product_no` ON `stock_batches` (`org_id`,`product_id`,`batch_no`);--> statement-breakpoint
CREATE INDEX `batch_expiry` ON `stock_batches` (`org_id`,`expiry_date`);--> statement-breakpoint
CREATE TABLE `stock_serials` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`product_id` integer NOT NULL,
	`serial_no` text NOT NULL,
	`status` text DEFAULT 'in_stock' NOT NULL,
	`warehouse_id` integer,
	`unit_cost` integer DEFAULT 0 NOT NULL,
	`source_type` text,
	`source_id` integer,
	`received_at` integer DEFAULT (unixepoch()) NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`warehouse_id`) REFERENCES `warehouses`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `serial_product_no` ON `stock_serials` (`org_id`,`product_id`,`serial_no`);--> statement-breakpoint
CREATE INDEX `serial_stock` ON `stock_serials` (`org_id`,`product_id`,`status`,`warehouse_id`);--> statement-breakpoint
CREATE TABLE `survey_answers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`response_id` integer NOT NULL,
	`question_id` integer NOT NULL,
	`value_num` integer,
	`value_text` text,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`response_id`) REFERENCES `survey_responses`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`question_id`) REFERENCES `survey_questions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `survey_answers_response` ON `survey_answers` (`response_id`);--> statement-breakpoint
CREATE INDEX `survey_answers_question` ON `survey_answers` (`question_id`);--> statement-breakpoint
CREATE TABLE `survey_participation` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`survey_id` integer NOT NULL,
	`employee_id` integer NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`survey_id`) REFERENCES `surveys`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `survey_participation_unique` ON `survey_participation` (`survey_id`,`employee_id`);--> statement-breakpoint
CREATE TABLE `survey_questions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`survey_id` integer NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`type` text NOT NULL,
	`text` text NOT NULL,
	`options` text DEFAULT '[]' NOT NULL,
	`required` integer DEFAULT true NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`survey_id`) REFERENCES `surveys`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `survey_questions_survey` ON `survey_questions` (`survey_id`,`position`);--> statement-breakpoint
CREATE TABLE `survey_responses` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`survey_id` integer NOT NULL,
	`employee_id` integer,
	`department_id` integer,
	`submitted_on` text NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`survey_id`) REFERENCES `surveys`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `survey_responses_survey` ON `survey_responses` (`survey_id`);--> statement-breakpoint
CREATE TABLE `surveys` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`kind` text DEFAULT 'pulse' NOT NULL,
	`anonymous` integer DEFAULT true NOT NULL,
	`audience` text DEFAULT 'all' NOT NULL,
	`department_ids` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`opens_on` text,
	`closes_on` text,
	`notified_at` integer,
	`created_by` integer,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `surveys_org` ON `surveys` (`org_id`,`status`);--> statement-breakpoint
CREATE TABLE `tax_declaration_windows` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`fy` integer NOT NULL,
	`declare_from` text NOT NULL,
	`declare_to` text NOT NULL,
	`proof_from` text NOT NULL,
	`proof_to` text NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tax_decl_window_org_fy` ON `tax_declaration_windows` (`org_id`,`fy`);--> statement-breakpoint
CREATE TABLE `tax_declarations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`employee_id` integer NOT NULL,
	`fy` integer NOT NULL,
	`regime` text DEFAULT 'new' NOT NULL,
	`status` text DEFAULT 'declared' NOT NULL,
	`declared` text DEFAULT '{}' NOT NULL,
	`verified` text DEFAULT '{}' NOT NULL,
	`proof_note` text,
	`hr_note` text,
	`proof_submitted_at` integer,
	`verified_at` integer,
	`verified_by` integer,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`verified_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tax_decl_emp_fy` ON `tax_declarations` (`org_id`,`employee_id`,`fy`);--> statement-breakpoint
CREATE INDEX `tax_decl_org_fy` ON `tax_declarations` (`org_id`,`fy`);--> statement-breakpoint
CREATE TABLE `vendor_portal_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`po_id` integer NOT NULL,
	`vendor_id` integer NOT NULL,
	`kind` text NOT NULL,
	`message` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`po_id`) REFERENCES `purchase_orders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`vendor_id`) REFERENCES `vendors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `vendor_events_po` ON `vendor_portal_events` (`po_id`);--> statement-breakpoint
CREATE TABLE `whatsapp_connections` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`phone_number_id` text NOT NULL,
	`display_phone` text,
	`config_enc` text NOT NULL,
	`verify_token_hash` text NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `whatsapp_org` ON `whatsapp_connections` (`org_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `whatsapp_phone` ON `whatsapp_connections` (`phone_number_id`);--> statement-breakpoint
CREATE INDEX `whatsapp_verify` ON `whatsapp_connections` (`verify_token_hash`);--> statement-breakpoint
ALTER TABLE `attendance` ADD `shift_id` integer;--> statement-breakpoint
ALTER TABLE `attendance` ADD `late_minutes` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `attendance` ADD `early_minutes` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `attendance` ADD `overtime_minutes` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `attendance` ADD `worked_minutes` integer;--> statement-breakpoint
ALTER TABLE `attendance` ADD `source` text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE `companies` ADD `default_currency` text;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD `currency` text;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD `exchange_rate` real DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD `base_subtotal` integer;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD `base_tax_total` integer;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD `base_total` integer;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD `ar_base` integer;--> statement-breakpoint
ALTER TABLE `employees` ADD `pension_scheme` text;--> statement-breakpoint
ALTER TABLE `employees` ADD `biometric_id` text;--> statement-breakpoint
ALTER TABLE `employees` ADD `default_shift_id` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `employee_org_biometric` ON `employees` (`org_id`,`biometric_id`);--> statement-breakpoint
ALTER TABLE `expenses` ADD `currency` text;--> statement-breakpoint
ALTER TABLE `expenses` ADD `exchange_rate` real DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `expenses` ADD `base_amount` integer;--> statement-breakpoint
ALTER TABLE `expenses` ADD `base_tax_amount` integer;--> statement-breakpoint
ALTER TABLE `expenses` ADD `base_total` integer;--> statement-breakpoint
ALTER TABLE `expenses` ADD `paid_rate` real;--> statement-breakpoint
ALTER TABLE `expenses` ADD `paid_base` integer;--> statement-breakpoint
ALTER TABLE `expenses` ADD `fx_diff` integer;--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD `hsn_code` text;--> statement-breakpoint
ALTER TABLE `invoices` ADD `currency` text;--> statement-breakpoint
ALTER TABLE `invoices` ADD `exchange_rate` real DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `invoices` ADD `base_subtotal` integer;--> statement-breakpoint
ALTER TABLE `invoices` ADD `base_tax_total` integer;--> statement-breakpoint
ALTER TABLE `invoices` ADD `base_total` integer;--> statement-breakpoint
ALTER TABLE `invoices` ADD `customer_city` text;--> statement-breakpoint
ALTER TABLE `invoices` ADD `customer_pincode` text;--> statement-breakpoint
ALTER TABLE `invoices` ADD `customer_country` text;--> statement-breakpoint
ALTER TABLE `invoices` ADD `irn` text;--> statement-breakpoint
ALTER TABLE `invoices` ADD `irn_ack_no` text;--> statement-breakpoint
ALTER TABLE `invoices` ADD `irn_ack_date` text;--> statement-breakpoint
ALTER TABLE `invoices` ADD `irn_signed_qr` text;--> statement-breakpoint
ALTER TABLE `invoices` ADD `einvoice_uuid` text;--> statement-breakpoint
ALTER TABLE `invoices` ADD `einvoice_ref` text;--> statement-breakpoint
ALTER TABLE `invoices` ADD `einvoice_exported_at` integer;--> statement-breakpoint
ALTER TABLE `payments` ADD `exchange_rate` real;--> statement-breakpoint
ALTER TABLE `payments` ADD `base_amount` integer;--> statement-breakpoint
ALTER TABLE `payments` ADD `ar_base` integer;--> statement-breakpoint
ALTER TABLE `payments` ADD `fx_diff` integer;--> statement-breakpoint
ALTER TABLE `products` ADD `tracking_mode` text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE `products` ADD `shelf_life_days` integer;--> statement-breakpoint
ALTER TABLE `purchase_order_lines` ADD `batch_no` text;--> statement-breakpoint
ALTER TABLE `purchase_order_lines` ADD `mfg_date` text;--> statement-breakpoint
ALTER TABLE `purchase_order_lines` ADD `expiry_date` text;--> statement-breakpoint
ALTER TABLE `purchase_order_lines` ADD `serials` text;--> statement-breakpoint
ALTER TABLE `purchase_order_lines` ADD `shipped_qty` real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `vendor_acknowledged_at` integer;--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `vendor_expected_date` text;--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `vendor_notes` text;--> statement-breakpoint
ALTER TABLE `ticket_messages` ADD `external_id` text;--> statement-breakpoint
ALTER TABLE `ticket_messages` ADD `delivery_status` text;--> statement-breakpoint
ALTER TABLE `ticket_messages` ADD `delivery_error` text;--> statement-breakpoint
CREATE UNIQUE INDEX `ticket_msgs_external` ON `ticket_messages` (`org_id`,`external_id`);--> statement-breakpoint
ALTER TABLE `tickets` ADD `requester_phone` text;--> statement-breakpoint
ALTER TABLE `tickets` ADD `channel_ref` text;--> statement-breakpoint
ALTER TABLE `vendors` ADD `default_currency` text;--> statement-breakpoint
ALTER TABLE `vendors` ADD `portal_token` text;--> statement-breakpoint
ALTER TABLE `vendors` ADD `portal_token_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `vendors_portal_token` ON `vendors` (`portal_token`);