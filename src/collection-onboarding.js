export const collectionWelcome = 'Привет! Спасибо за выбор бота "Твои рецепты". Какая у тебя цель?';
export const chatWelcomeGoals = [
  { text: 'Я какой-нибудь рецепт на сегодня', view: 'discover', entry: 'today' },
  { text: 'Я ищу рецепт конкретного блюда', view: 'discover', entry: 'dish' },
  { text: 'Я хочу запланировать рацион на неделю', view: 'meal-plan', entry: 'week' }
];
export const welcomeGoals = [
  { text: 'Хочу конкретный рецепт', view: 'discover', entry: 'find' },
  { text: 'Хочу рецепт из того, что есть дома', view: 'discover', entry: 'products' },
  { text: 'Хочу сохранять рецепты из соцсетей', view: 'collection', entry: 'social' },
  { text: 'Планировать меню на неделю', view: 'meal-plan', entry: 'draft' }
];
export const collectionSaved = 'Рецепт сохранён в «Моей коллекции». Можешь отправить следующий или открыть коллекцию.';
export const collectionButtonText = 'Открыть мою коллекцию';
