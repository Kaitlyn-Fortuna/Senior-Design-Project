<script setup>
// Chevron button that opens/closes the nearest <Collapsible> panel.
import { computed } from "vue";
import { ChevronDownIcon } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

const props = defineProps({
  open: { type: Boolean, required: true },
  label: { type: String, required: true },
});

const actionLabel = computed(
  () => `${props.open ? "Collapse" : "Expand"} ${props.label}`,
);
</script>

<template>
  <CollapsibleTrigger as-child>
    <Button
      variant="ghost"
      size="icon-sm"
      :aria-label="actionLabel"
      :title="actionLabel"
    >
      <ChevronDownIcon
        :class="cn('transition-transform duration-200', !open && '-rotate-90')"
      />
    </Button>
  </CollapsibleTrigger>
</template>
